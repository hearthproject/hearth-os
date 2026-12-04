import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Brain, Check, Clock3, FolderOpen, Plus, RefreshCw, ShieldCheck, ThumbsDown, ThumbsUp, Trash2 } from "lucide-react";
import { api } from "../lib/api.ts";
import { formatDate } from "../lib/format.ts";

type MemorySnapshot = Awaited<ReturnType<typeof api.memory>>;
type Memory = MemorySnapshot["memories"][number];

const TABS = [
  { id: "all", label: "全部" },
  { id: "always_on", label: "常驻" },
  { id: "on_demand", label: "按需" },
  { id: "candidate", label: "待确认" },
  { id: "conflict", label: "冲突" },
  { id: "method", label: "方法" },
  { id: "forgotten", label: "已遗忘" }
] as const;

type TabId = (typeof TABS)[number]["id"];

const HALF_LIFE: Record<string, number> = {
  instructions: 730,
  curated: 365,
  prospective: 45,
  episodic: 30
};

/** Mirrors apps/server/src/memory-recall.ts so the inspector shows the same decay. */
function decayFactor(memory: Memory, now = Date.now()): number {
  const reference = memory.lastRecalledAt || memory.updatedAt;
  if (!reference) return 1;
  const ageDays = Math.max(0, now - Date.parse(reference)) / 86_400_000;
  const halfLife = HALF_LIFE[memory.tier] ?? 30;
  const floor = memory.tier === "instructions" ? 0.85 : memory.tier === "curated" ? 0.7 : 0.4;
  const recallBoost = Math.min(30, memory.recallCount * 3);
  const decayed = Math.pow(0.5, Math.max(0, ageDays - recallBoost) / halfLife);
  return floor + (1 - floor) * decayed;
}

function laneOf(memory: Memory): "always_on" | "on_demand" | "review" {
  if (memory.tier === "review") return "review";
  if (memory.tier === "instructions" || memory.tier === "curated") return "always_on";
  return "on_demand";
}

function activeCount(memories: Memory[]): number {
  return memories.filter((memory) => memory.status !== "forgotten").length;
}

export function MemoryPage() {
  const [tab, setTab] = useState<TabId>("all");
  const snapshot = useQuery({ queryKey: ["memory"], queryFn: api.memory, refetchInterval: 30_000 });
  const storage = useQuery({ queryKey: ["memory-storage"], queryFn: api.memoryStorage });
  const data = snapshot.data;

  const memories = useMemo(() => (data?.memories ?? []).filter((memory) => memory.status !== "forgotten"), [data]);
  const filtered = useMemo(() => {
    if (tab === "all") return memories;
    if (tab === "candidate") return data?.memories.filter((memory) => memory.status === "candidate") ?? [];
    if (tab === "conflict") return memories.filter((memory) => memory.status === "conflict");
    if (tab === "method") return memories.filter((memory) => memory.kind === "method");
    if (tab === "forgotten") return data?.memories.filter((memory) => memory.status === "forgotten") ?? [];
    return memories.filter((memory) => laneOf(memory) === tab);
  }, [memories, data, tab]);

  const counts = useMemo(() => ({
    total: activeCount(data?.memories ?? []),
    alwaysOn: memories.filter((memory) => laneOf(memory) === "always_on").length,
    candidates: data?.memories.filter((memory) => memory.status === "candidate").length ?? 0,
    conflicts: data?.conflicts.filter((conflict) => conflict.status === "pending").length ?? 0,
    recalls: data?.recalls.length ?? 0
  }), [memories, data]);

  return (
    <div className="page memory-page">
      <header className="page-head memory-inspector-head">
        <div>
          <h1>记忆</h1>
          <p className="memory-inspector-lead">文件是唯一真源，数据库只做索引；常驻是你的规则与偏好，按需只在相关时注入。</p>
        </div>
        <div className="memory-stats">
          <Stat icon={<Brain size={15} />} label="记忆" value={counts.total} />
          <Stat icon={<ShieldCheck size={15} />} label="常驻" value={counts.alwaysOn} />
          <Stat icon={<Plus size={15} />} label="待确认" value={counts.candidates} />
          <Stat icon={<AlertTriangle size={15} />} label="待解决冲突" value={counts.conflicts} />
          <Stat icon={<Clock3 size={15} />} label="近次召回" value={counts.recalls} />
        </div>
      </header>

      <div className="memory-toolbar">
        <NewPreferenceForm />
        <PreviewPanel />
        <StoragePanel storage={storage.data} onReindex={async () => { await api.memoryReindex(); await snapshot.refetch(); await storage.refetch(); }} />
      </div>

      <div className="memory-tabs" role="tablist" aria-label="记忆筛选">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`memory-tab${tab === item.id ? " active" : ""}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
            {item.id === "conflict" && counts.conflicts > 0 ? <span className="memory-tab-count">{counts.conflicts}</span> : null}
            {item.id === "candidate" && counts.candidates > 0 ? <span className="memory-tab-count">{counts.candidates}</span> : null}
          </button>
        ))}
      </div>

      {snapshot.isPending ? <p className="section-empty">正在读取记忆…</p> : null}
      {snapshot.isError ? <p className="section-empty">记忆读取失败：{String(snapshot.error)}</p> : null}

      {(data?.conflicts ?? []).some((conflict) => conflict.status === "pending") ? (
        <section className="memory-conflicts">
          <h2>待解决冲突</h2>
          {(data?.conflicts ?? []).filter((conflict) => conflict.status === "pending").map((conflict) => (
            <ConflictCard key={conflict.id} conflict={conflict} memories={data?.memories ?? []} />
          ))}
        </section>
      ) : null}

      <section className="memory-list" aria-live="polite">
        {filtered.map((memory) => (
          <MemoryCard key={memory.id} memory={memory} />
        ))}
        {!snapshot.isPending && filtered.length === 0 ? (
          <p className="section-empty">当前筛选下没有记忆。点“新建偏好”开始。</p>
        ) : null}
      </section>
    </div>
  );
}

function Stat({ icon, label, value }: { icon: ReactNode; label: string; value: number }) {
  return (
    <span className="memory-stat">
      {icon}
      <span>{label}</span>
      <strong>{value}</strong>
    </span>
  );
}

function NewPreferenceForm() {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState("");
  const [scope, setScope] = useState("global");
  const [alwaysOn, setAlwaysOn] = useState(true);
  const create = useMutation({
    mutationFn: async () => {
      const created = await api.memoryCreate({
        kind: "preference",
        content,
        subjectKey: "preference.user." + Date.now().toString(36),
        scope,
        tier: alwaysOn ? "curated" : "episodic",
        confidence: "high",
        source: { type: "user", id: null, label: "用户新建", excerpt: null }
      });
      return api.memoryConfirm(created.id);
    },
    onSuccess: async () => {
      setContent("");
      setOpen(false);
      await client.invalidateQueries({ queryKey: ["memory"] });
    }
  });
  if (!open) {
    return <button type="button" className="memory-action primary" onClick={() => setOpen(true)}><Plus size={14} /> 新建偏好/规则</button>;
  }
  return (
    <form className="memory-new-form" onSubmit={(event: FormEvent) => { event.preventDefault(); if (content.trim()) create.mutate(); }}>
      <textarea value={content} onChange={(event) => setContent(event.target.value)} placeholder="例如：我不喜欢夸张表达，回答直接一点。" rows={2} />
      <div className="memory-new-row">
        <label>
          范围
          <input value={scope} onChange={(event) => setScope(event.target.value)} placeholder="global / project:..." />
        </label>
        <label className="memory-check">
          <input type="checkbox" checked={alwaysOn} onChange={(event) => setAlwaysOn(event.target.checked)} />
          设为常驻
        </label>
        <button type="submit" className="memory-action primary" disabled={create.isPending || !content.trim()}>{create.isPending ? "保存中…" : "保存"}</button>
        <button type="button" className="memory-action" onClick={() => setOpen(false)}>取消</button>
      </div>
      {create.isError ? <p className="memory-error">{String(create.error)}</p> : null}
    </form>
  );
}

function PreviewPanel() {
  const [text, setText] = useState("");
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.memoryPreview>> | null>(null);
  const preview = useMutation({
    mutationFn: () => api.memoryPreview(text, "chat"),
    onSuccess: setResult
  });
  return (
    <div className="memory-preview">
      <div className="memory-preview-row">
        <input value={text} onChange={(event) => setText(event.target.value)} placeholder="输入一句话，预览下一轮会注入哪些记忆" />
        <button type="button" className="memory-action" disabled={!text.trim() || preview.isPending} onClick={() => preview.mutate()}>预览</button>
      </div>
      {result ? (
        <div className="memory-preview-result">
          <span>{result.memories.length} 条 / {result.usedChars} 字</span>
          {result.memories.length === 0 ? <span className="muted">没有相关记忆会被注入。</span> : result.memories.map((memory) => (
            <div key={memory.id} className="memory-preview-item">
              <strong>{memory.kind}</strong>
              <span>{memory.content.slice(0, 120)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function StoragePanel({ storage, onReindex }: {
  storage: Awaited<ReturnType<typeof api.memoryStorage>> | undefined;
  onReindex: () => Promise<void>;
 }) {
  const [busy, setBusy] = useState(false);
  if (!storage) return null;
  return (
    <div className="memory-storage">
      <span><FolderOpen size={13} /> {storage.storage === "files" ? "文件真源" : "数据库模式"} · {storage.counts.memories} 条</span>
      <code title={storage.root}>{storage.root}</code>
      <button type="button" className="memory-action" onClick={() => { void navigator.clipboard?.writeText(storage.root); }}>复制路径</button>
      <button type="button" className="memory-action" disabled={busy} onClick={async () => { setBusy(true); try { await onReindex(); } finally { setBusy(false); } }}>
        <RefreshCw size={13} /> {busy ? "重建中…" : "重建索引"}
      </button>
    </div>
  );
}

function ConflictCard({ conflict, memories }: { conflict: MemorySnapshot["conflicts"][number]; memories: Memory[] }) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const sides = conflict.memoryIds.map((id) => memories.find((memory) => memory.id === id)).filter(Boolean) as Memory[];
  async function resolve(resolution: "keep_left" | "keep_right") {
    setBusy(true);
    try {
      await api.memoryResolveConflict(conflict.id, resolution, "用户在记忆页裁决");
      await client.invalidateQueries({ queryKey: ["memory"] });
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="memory-conflict-row">
      <div className="memory-conflict-sides">
        {sides.map((memory, index) => (
          <div key={memory.id} className="memory-conflict-side">
            <span className="memory-kind">{index === 0 ? "左" : "右"} · {memory.source.label} · {formatDate(memory.updatedAt)}</span>
            <p>{memory.content}</p>
          </div>
        ))}
      </div>
      <div className="memory-conflict-actions">
        <button type="button" className="memory-action" disabled={busy} onClick={() => { void resolve("keep_left"); }}>保留左</button>
        <button type="button" className="memory-action" disabled={busy} onClick={() => { void resolve("keep_right"); }}>保留右</button>
        <span className="muted">{conflict.note || "解决前不会注入"}</span>
      </div>
    </article>
  );
}

function MemoryCard({ memory }: { memory: Memory }) {
  const client = useQueryClient();
  const decay = decayFactor(memory);
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
      await client.invalidateQueries({ queryKey: ["memory"] });
    } finally {
      setBusy(false);
    }
  }
  const isMethod = memory.kind === "method";
  return (
    <article className={`memory-card memory-inspector-card${memory.status === "conflict" ? " has-conflict" : ""}`}>
      <div className="memory-inspector-main">
        <div className="memory-card-top">
          <span className={`memory-lane ${laneOf(memory)}`}>{laneOf(memory) === "always_on" ? "常驻" : laneOf(memory) === "review" ? "仅查看" : "按需"}</span>
          <span className="memory-kind">{memory.tier}</span>
          <span className="memory-kind">{memory.kind}</span>
          <span className="memory-kind">{memory.scope}</span>
          {memory.status !== "active" ? <span className="memory-lane conflict">{memory.status}</span> : null}
          {memory.feedbackScore ? <span className="memory-kind">反馈 {memory.feedbackScore > 0 ? "+" : ""}{memory.feedbackScore}</span> : null}
          <span className="memory-card-time">{formatDate(memory.updatedAt)}</span>
        </div>
        <p className="memory-inspector-content">{memory.content}</p>
        <div className="memory-provenance">
          <span title="来源类型">origin={memory.originClass}</span>
          <span title="来源">source={memory.source.label}</span>
          <span title="信任">trust={memory.trust}</span>
          <span title="置信度">confidence={memory.confidence}</span>
          {memory.lastRecalledAt ? <span>最近召回={formatDate(memory.lastRecalledAt)}</span> : null}
          {memory.supersedesId ? <span title="替代了旧记忆">supersedes={memory.supersedesId.slice(0, 8)}</span> : null}
          {memory.filePath ? <span title={memory.filePath}>file={memory.filePath.split(/[\\/]/).pop()}</span> : null}
        </div>
      </div>
      <div className="memory-decay" title={`衰减系数 ${decay.toFixed(2)}`}>
        <span className="memory-decay-label">新鲜度</span>
        <div className="memory-decay-track">
          <div className="memory-decay-fill" style={{ width: `${Math.round(decay * 100)}%` }} />
        </div>
        <span className="memory-decay-value">{Math.round(decay * 100)}%</span>
      </div>
      <div className="memory-card-actions">
        {memory.status === "candidate" ? (
          <button type="button" className="memory-action primary" disabled={busy} onClick={() => { void run(() => api.memoryConfirm(memory.id)); }}>
            <Check size={13} /> {memory.kind === "preference" ? "确认并常驻" : "确认"}
          </button>
        ) : null}
        {isMethod ? (
          <>
            <button type="button" className="memory-action" disabled={busy} onClick={() => { void run(() => api.memoryMethodDecision(memory.id, "trial")); }}>试用</button>
            <button type="button" className="memory-action" disabled={busy} onClick={() => { void run(() => api.memoryMethodDecision(memory.id, "adopt")); }}>采纳</button>
            <button type="button" className="memory-action" disabled={busy} onClick={() => { void run(() => api.memoryMethodDecision(memory.id, "revert")); }}>回滚</button>
          </>
        ) : (
          <>
            {memory.status === "active" && laneOf(memory) !== "always_on" ? (
              <button type="button" className="memory-action" disabled={busy} onClick={() => { void run(() => api.memoryTier(memory.id, "curated")); }}>设为常驻</button>
            ) : null}
            {memory.status === "active" && laneOf(memory) === "always_on" ? (
              <button type="button" className="memory-action" disabled={busy} onClick={() => { void run(() => api.memoryTier(memory.id, "episodic")); }}>取消常驻</button>
            ) : null}
            <button type="button" className="memory-action" disabled={busy} onClick={() => { void run(() => api.memoryFeedback(memory.id, true)); }} title="有用"><ThumbsUp size={13} /></button>
            <button type="button" className="memory-action" disabled={busy} onClick={() => { void run(() => api.memoryFeedback(memory.id, false)); }} title="没用"><ThumbsDown size={13} /></button>
            <button type="button" className="memory-action" disabled={busy} onClick={() => {
              const next = window.prompt("改成什么内容？", memory.content);
              if (next && next !== memory.content) void run(() => api.memorySupersede(memory.id, next, "用户在记忆页更新"));
            }}>编辑</button>
            <button type="button" className="memory-action danger" disabled={busy} onClick={() => { if (window.confirm("遗忘这条记忆？会写墓碑，自动提取不能复活。")) void run(() => api.memoryForget(memory.id)); }} title="遗忘"><Trash2 size={13} /></button>
          </>
        )}
      </div>
    </article>
  );
}
