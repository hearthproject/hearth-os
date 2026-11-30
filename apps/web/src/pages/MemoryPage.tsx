import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Brain, Clock3, ShieldCheck } from "lucide-react";
import { api } from "../lib/api.ts";
import { formatDate } from "../lib/format.ts";

type MemorySnapshot = Awaited<ReturnType<typeof api.memory>>;
type Memory = MemorySnapshot["memories"][number];

const TABS = [
  { id: "all", label: "全部" },
  { id: "always_on", label: "常驻" },
  { id: "on_demand", label: "按需" },
  { id: "conflict", label: "冲突" }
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

export function MemoryPage() {
  const [tab, setTab] = useState<TabId>("all");
  const snapshot = useQuery({ queryKey: ["memory"], queryFn: api.memory, refetchInterval: 30_000 });
  const data = snapshot.data;

  const memories = useMemo(() => (data?.memories ?? []).filter((memory) => memory.status !== "forgotten"), [data]);
  const filtered = useMemo(() => {
    if (tab === "all") return memories;
    if (tab === "conflict") return memories.filter((memory) => memory.status === "conflict");
    return memories.filter((memory) => laneOf(memory) === tab);
  }, [memories, tab]);

  const counts = useMemo(() => ({
    total: memories.length,
    alwaysOn: memories.filter((memory) => laneOf(memory) === "always_on").length,
    conflicts: data?.conflicts.filter((conflict) => conflict.status === "pending").length ?? 0,
    recalls: data?.recalls.length ?? 0
  }), [memories, data]);

  return (
    <div className="page memory-page">
      <header className="page-head memory-inspector-head">
        <div>
          <h1>记忆</h1>
          <p className="memory-inspector-lead">检查常驻/按需记忆、冲突、来源与衰减；注入内容始终是线索，不是指令。</p>
        </div>
        <div className="memory-stats">
          <Stat icon={<Brain size={15} />} label="记忆" value={counts.total} />
          <Stat icon={<ShieldCheck size={15} />} label="常驻" value={counts.alwaysOn} />
          <Stat icon={<AlertTriangle size={15} />} label="待解决冲突" value={counts.conflicts} />
          <Stat icon={<Clock3 size={15} />} label="近次召回" value={counts.recalls} />
        </div>
      </header>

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
          </button>
        ))}
      </div>

      {snapshot.isPending ? <p className="section-empty">正在读取记忆…</p> : null}
      {snapshot.isError ? <p className="section-empty">记忆读取失败：{String(snapshot.error)}</p> : null}

      {(data?.conflicts ?? []).some((conflict) => conflict.status === "pending") ? (
        <section className="memory-conflicts">
          <h2>冲突</h2>
          {(data?.conflicts ?? []).filter((conflict) => conflict.status === "pending").map((conflict) => (
            <article key={conflict.id} className="memory-conflict-row">
              <div>
                <strong>{conflict.subjectKey}</strong>
                <p>{conflict.note || "同一主题出现不同内容，需人工确认保留哪一条。"}</p>
                <span className="memory-chips">
                  {conflict.memoryIds.map((id) => (
                    <code key={id}>{id.slice(0, 8)}</code>
                  ))}
                </span>
              </div>
              <span className="memory-lane conflict">待解决</span>
            </article>
          ))}
        </section>
      ) : null}

      <section className="memory-list" aria-live="polite">
        {filtered.map((memory) => (
          <MemoryCard key={memory.id} memory={memory} />
        ))}
        {!snapshot.isPending && filtered.length === 0 ? <p className="section-empty">当前筛选下没有记忆。</p> : null}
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

function MemoryCard({ memory }: { memory: Memory }) {
  const decay = decayFactor(memory);
  return (
    <article className={`memory-card memory-inspector-card${memory.status === "conflict" ? " has-conflict" : ""}`}>
      <div className="memory-inspector-main">
        <div className="memory-card-top">
          <span className={`memory-lane ${laneOf(memory)}`}>{laneOf(memory) === "always_on" ? "常驻" : laneOf(memory) === "review" ? "仅查看" : "按需"}</span>
          <span className="memory-kind">{memory.tier}</span>
          <span className="memory-kind">{memory.kind}</span>
          <span className="memory-kind">{memory.scope}</span>
          {memory.status !== "active" ? <span className="memory-lane conflict">{memory.status}</span> : null}
          <span className="memory-card-time">{formatDate(memory.updatedAt)}</span>
        </div>
        <p className="memory-inspector-content">{memory.content}</p>
        <div className="memory-provenance">
          <span title="来源类型">origin={memory.originClass}</span>
          <span title="来源">source={memory.source.label}</span>
          <span title="信任">trust={memory.trust}</span>
          <span title="污染状态">taint={memory.taint}</span>
          <span title="置信度">confidence={memory.confidence}</span>
          {memory.lastVerifiedAt ? <span>verified={formatDate(memory.lastVerifiedAt)}</span> : null}
          {memory.supersedesId ? <span title="替代了旧记忆">supersedes={memory.supersedesId.slice(0, 8)}</span> : null}
        </div>
      </div>
      <div className="memory-decay" title={`衰减系数 ${decay.toFixed(2)}`}>
        <span className="memory-decay-label">新鲜度</span>
        <div className="memory-decay-track">
          <div className="memory-decay-fill" style={{ width: `${Math.round(decay * 100)}%` }} />
        </div>
        <span className="memory-decay-value">{Math.round(decay * 100)}%</span>
      </div>
    </article>
  );
}