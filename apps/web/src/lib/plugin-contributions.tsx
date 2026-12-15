import {
  createContext,
  useContext,
  useMemo,
  type ReactNode
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Blocks,
  CalendarClock,
  CheckSquare,
  CircleHelp,
  FileText,
  FolderKanban,
  Gauge,
  Library,
  Link2,
  MessageCircle,
  Plug,
  Settings2,
  Sparkles,
  TerminalSquare,
  Workflow,
  type LucideIcon
} from "lucide-react";
import { Link, NavLink } from "react-router-dom";
import {
  isTrustedLocalComponent,
  type JsonObject,
  type JsonValue,
  type TrustedLocalComponent,
  type UiContributionV1,
  type UiSlot
} from "@hearth/plugin-api";
import { api, type PluginModeView, type PluginUiEntry } from "./api.ts";

const ICONS: Record<string, LucideIcon> = {
  activity: Activity,
  blocks: Blocks,
  calendar: CalendarClock,
  check: CheckSquare,
  file: FileText,
  folder: FolderKanban,
  gauge: Gauge,
  library: Library,
  link: Link2,
  message: MessageCircle,
  plug: Plug,
  settings: Settings2,
  sparkles: Sparkles,
  terminal: TerminalSquare,
  workflow: Workflow
};

interface PluginUiState {
  generationId: string;
  entries: PluginUiEntry[];
  modes: PluginModeView[];
  loading: boolean;
  error: string | null;
}

const PluginUiContext = createContext<PluginUiState>({
  generationId: "",
  entries: [],
  modes: [],
  loading: false,
  error: null
});

export function PluginUiProvider({ children }: { children: ReactNode }) {
  const query = useQuery({
    queryKey: ["plugins", "inspect"],
    queryFn: api.pluginsInspect,
    staleTime: 15_000,
    refetchOnWindowFocus: true
  });
  const value = useMemo<PluginUiState>(() => ({
    generationId: query.data?.generationId ?? query.data?.generation.generationId ?? "",
    entries: query.data?.runtime.uiEntries ?? [],
    modes: query.data?.modes ?? [],
    loading: query.isLoading,
    error: query.error instanceof Error ? query.error.message : null
  }), [query.data, query.error, query.isLoading]);
  return <PluginUiContext.Provider value={value}>{children}</PluginUiContext.Provider>;
}

export function usePluginUi(slot?: UiSlot): PluginUiEntry[] {
  const state = useContext(PluginUiContext);
  return useMemo(() => state.entries
    .filter((entry) => !slot || entry.contribution.slot === slot)
    .sort((left, right) => right.contribution.priority - left.contribution.priority), [slot, state.entries]);
}

/** Installed capability modes (standard / creation / third-party). */
export function usePluginModes(): PluginModeView[] {
  return useContext(PluginUiContext).modes;
}


export interface PluginNavView {
  id: string;
  label: string;
  path: string;
  icon: LucideIcon;
  placement: "main" | "footer";
  end?: boolean;
  keywords: string[];
}

export function usePluginNav(placement: "main" | "footer"): PluginNavView[] {
  const entries = usePluginUi(placement === "main" ? "shell.nav.main" : "shell.nav.footer");
  return useMemo(() => entries.flatMap(({ pluginId, contribution }) => {
    const path = stringProp(contribution.props.path);
    if (!path || !path.startsWith("/")) return [];
    return [{
      id: `${pluginId}:${contribution.id}`,
      label: contribution.title,
      path,
      icon: iconFor(contribution.icon),
      placement,
      keywords: [
        contribution.title,
        pluginId,
        path,
        ...arrayStrings(contribution.props.keywords)
      ]
    }];
  }), [entries, placement]);
}

export function PluginSlot({
  slot,
  className,
  context,
  empty = null
}: {
  slot: UiSlot;
  className?: string;
  context?: JsonObject;
  empty?: ReactNode;
}) {
  const entries = usePluginUi(slot).filter(({ contribution }) => visible(contribution.visibleWhen, context ?? {}));
  if (entries.length === 0) return <>{empty}</>;
  return (
    <div className={["plugin-slot", `plugin-slot-${slot.replaceAll(".", "-")}`, className].filter(Boolean).join(" ")} data-plugin-slot={slot}>
      {entries.map(({ pluginId, contribution }) => (
        <PluginContribution key={`${pluginId}:${contribution.id}`} pluginId={pluginId} contribution={contribution} />
      ))}
    </div>
  );
}

export function PluginContribution({ pluginId, contribution }: { pluginId: string; contribution: UiContributionV1 }) {
  const queryClient = useQueryClient();
  const Icon = iconFor(contribution.icon);
  const runAction = async (method: string, path: string, confirmText: string | null) => {
    if (confirmText && !window.confirm(confirmText)) return;
    const response = await fetch(path, {
      method,
      headers: { accept: "application/json" }
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null) as { message?: unknown } | null;
      throw new Error(typeof payload?.message === "string" ? payload.message : `插件动作失败（${response.status}）`);
    }
    await queryClient.invalidateQueries({ queryKey: ["plugins"] });
  };

  return (
    <section className="plugin-contribution" data-plugin-id={pluginId} data-renderer={contribution.renderer}>
      <header className="plugin-contribution-head">
        <span className="plugin-contribution-icon"><Icon size={15} /></span>
        <div>
          <strong>{contribution.title}</strong>
          <small>{pluginId}</small>
        </div>
      </header>
      <PluginRenderer contribution={contribution} />
      {contribution.actions.length > 0 && (
        <div className="plugin-contribution-actions">
          {contribution.actions.map((action) => (
            <button
              key={action.id}
              type="button"
              className="ghost-button"
              onClick={() => void runAction(action.method, action.path, action.confirmText).catch((error) => window.alert(error.message))}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function PluginRenderer({ contribution }: { contribution: UiContributionV1 }) {
  const props = contribution.props;
  switch (contribution.renderer) {
    case "table":
      return <PluginTable props={props} />;
    case "form":
      return <PluginForm props={props} />;
    case "workflow":
      return <PluginWorkflow props={props} />;
    case "tool-result":
      return <pre className="plugin-data-block">{stringProp(props.content) ?? stringify(props.value)}</pre>;
    case "diagnostic-list":
      return <PluginDiagnostics value={props.diagnostics ?? props.items} />;
    case "empty-state":
      return <p className="plugin-empty-copy">{stringProp(props.message) ?? "这里暂时没有内容。"}</p>;
    case "trusted-local-component":
      return <PluginTrustedLocalComponent name={contribution.component} props={props} />;
  }
}

function PluginTrustedLocalComponent({
  name,
  props
}: {
  name: string | null;
  props: JsonObject;
}) {
  if (!isTrustedLocalComponent(name)) {
    return (
      <p className="plugin-empty-copy" role="alert">
        此本地组件不在宿主白名单中，已拒绝渲染。
      </p>
    );
  }
  const components: Record<TrustedLocalComponent, (input: JsonObject) => ReactNode> = {
    "status-summary": renderStatusSummary,
    "metric-grid": renderMetricGrid,
    "quick-link": renderQuickLink
  };
  return <div className="plugin-trusted-component" data-local-component={name}>{components[name](props)}</div>;
}

function renderStatusSummary(props: JsonObject): ReactNode {
  const tone = stringProp(props.tone) === "warning"
    ? "warning"
    : stringProp(props.tone) === "error" ? "error" : "ok";
  return (
    <div className="plugin-status-summary" data-tone={tone}>
      <span className="status-dot" aria-hidden="true" />
      <div>
        <strong>{stringProp(props.title) ?? "状态"}</strong>
        <p>{stringProp(props.message) ?? stringProp(props.value) ?? "正常"}</p>
      </div>
    </div>
  );
}

function renderMetricGrid(props: JsonObject): ReactNode {
  const items = Array.isArray(props.items) ? props.items.filter(isObject) : [];
  if (items.length === 0) return <p className="plugin-empty-copy">暂无指标。</p>;
  return (
    <dl className="plugin-metric-grid">
      {items.map((item, index) => (
        <div key={String(item.id ?? index)}>
          <dt>{String(item.label ?? item.id ?? `指标 ${index + 1}`)}</dt>
          <dd>{displayValue(item.value)}</dd>
          {typeof item.detail === "string" && <small>{item.detail}</small>}
        </div>
      ))}
    </dl>
  );
}

function renderQuickLink(props: JsonObject): ReactNode {
  const path = stringProp(props.path);
  if (!path || !path.startsWith("/")) return <p className="plugin-empty-copy">快速链接缺少有效的站内路径。</p>;
  return (
    <Link className="plugin-quick-link" to={path}>
      <span>{stringProp(props.label) ?? stringProp(props.title) ?? path}</span>
      <small>{stringProp(props.description) ?? ""}</small>
    </Link>
  );
}

function PluginTable({ props }: { props: JsonObject }) {
  const rows = Array.isArray(props.rows) ? props.rows : [];
  const columns = arrayStrings(props.columns);
  if (rows.length === 0) return <p className="plugin-empty-copy">{stringProp(props.empty) ?? "暂无记录。"}</p>;
  return (
    <div className="plugin-table-wrap">
      <table className="plugin-table">
        {columns.length > 0 && <thead><tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr></thead>}
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {(columns.length > 0 ? columns : objectKeys(row)).map((column) => (
                <td key={column}>{displayValue(isObject(row) ? row[column] : row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PluginForm({ props }: { props: JsonObject }) {
  const fields = Array.isArray(props.fields) ? props.fields.filter(isObject) : [];
  return (
    <div className="plugin-form-preview">
      {fields.map((field, index) => (
        <label key={String(field.id ?? index)}>
          <span>{String(field.label ?? field.id ?? `字段 ${index + 1}`)}</span>
          <input disabled placeholder={String(field.placeholder ?? "")} />
        </label>
      ))}
      <small>此表单由宿主 renderer 渲染。提交动作需在插件贡献中显式声明。</small>
    </div>
  );
}

function PluginWorkflow({ props }: { props: JsonObject }) {
  const steps = Array.isArray(props.steps) ? props.steps : [];
  return (
    <ol className="plugin-workflow-steps">
      {steps.map((step, index) => (
        <li key={index}>
          <strong>{isObject(step) ? String(step.title ?? step.id ?? `步骤 ${index + 1}`) : String(step)}</strong>
          <span>{isObject(step) ? displayValue(step.status ?? step.kind ?? null) : ""}</span>
        </li>
      ))}
    </ol>
  );
}

function PluginDiagnostics({ value }: { value: JsonValue | undefined }) {
  const items = Array.isArray(value) ? value.filter(isObject) : [];
  if (items.length === 0) return <p className="plugin-empty-copy">没有诊断项。</p>;
  return (
    <ul className="plugin-diagnostic-list">
      {items.map((item, index) => (
        <li key={String(item.code ?? index)} data-severity={String(item.severity ?? "info")}>
          <CircleHelp size={13} />
          <span>{String(item.message ?? item.code ?? "未知诊断")}</span>
        </li>
      ))}
    </ul>
  );
}

function visible(condition: JsonObject | null, context: JsonObject): boolean {
  if (!condition) return true;
  return Object.entries(condition).every(([key, expected]) => stable(context[key]) === stable(expected));
}

function iconFor(value: string | null): LucideIcon {
  return ICONS[value?.toLowerCase() ?? ""] ?? Plug;
}

function stringProp(value: JsonValue | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function arrayStrings(value: JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function objectKeys(value: JsonValue): string[] {
  return isObject(value) ? Object.keys(value) : ["值"];
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return stringify(value);
}

function stringify(value: unknown): string {
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

function stable(value: unknown): string {
  try { return JSON.stringify(value); } catch { return String(value); }
}

function isObject(value: unknown): value is Record<string, JsonValue> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function PluginNavLink({ item, mobile = false }: { item: PluginNavView; mobile?: boolean }) {
  const Icon = item.icon;
  const base = mobile ? "mobile-nav-item" : "nav-item";
  return (
    <NavLink
      to={item.path}
      end={item.end === true}
      className={({ isActive }) => isActive ? `${base} active` : base}
      title={item.label}
    >
      <Icon size={mobile ? 19 : 18} />
      <span className={mobile ? undefined : "nav-label"}>{item.label}</span>
    </NavLink>
  );
}
