import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type { JsonObject, JsonValue } from "@hearth/plugin-api";

type FormValue = string | number | boolean;
type Field = Record<string, JsonValue>;

export function PluginForm({ pluginId, props }: { pluginId: string; props: JsonObject }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [source, setSource] = useState<JsonObject | null>(null);
  const [values, setValues] = useState<Record<string, FormValue>>({});
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const configuredSource = stringProp(props.source);
  const configuredSubmit = stringProp(props.submit);
  const method = normalizeMutationMethod(props.method);
  const sourcePath = configuredSource ? samePluginRoute(pluginId, configuredSource) : null;
  const submitPath = configuredSubmit ? samePluginRoute(pluginId, configuredSubmit) : null;
  const fields = useMemo(() => {
    const dynamic = Array.isArray(source?.fields) ? source.fields.filter(isObject) : [];
    return dynamic.length > 0 ? dynamic : Array.isArray(props.fields) ? props.fields.filter(isObject) : [];
  }, [props.fields, source]);

  useEffect(() => {
    if (configuredSource && !sourcePath) {
      setSourceError("表单数据源只能访问当前插件自己的 Route");
      return;
    }
    if (!sourcePath) return;
    const controller = new AbortController();
    void requestJson(sourcePath, controller.signal)
      .then((payload) => {
        if (controller.signal.aborted) return;
        const nextSource: JsonObject = isObject(payload) ? payload : { rows: Array.isArray(payload) ? payload : [] };
        const nextFields = Array.isArray(nextSource.fields)
          ? nextSource.fields.filter(isObject)
          : Array.isArray(props.fields)
            ? props.fields.filter(isObject)
            : [];
        const nextDefaults = isObject(nextSource.values)
          ? nextSource.values
          : isObject(props.values)
            ? props.values
            : {};
        setSource(nextSource);
        setValues((current) => seedFormValues(current, nextFields, nextDefaults));
      })
      .catch((error) => {
        if (!controller.signal.aborted) setSourceError(safeErrorCode(error, "无法读取表单数据"));
      });
    return () => controller.abort();
  }, [configuredSource, sourcePath]);

  useEffect(() => {
    const defaults = isObject(source?.values) ? source.values : isObject(props.values) ? props.values : {};
    setValues((current) => seedFormValues(current, fields, defaults));
  }, [fields, props.values, source]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    setSubmitted(false);
    if (!submitPath) {
      setSubmitError("提交地址只能指向当前插件自己的 Route");
      return;
    }
    const confirmText = stringProp(props.confirmText);
    if (confirmText && !window.confirm(confirmText)) return;
    setSubmitting(true);
    try {
      const response = await fetch(submitPath, {
        method,
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify(values)
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new PluginRouteFailure(response.status, payload);
      await queryClient.invalidateQueries({ queryKey: ["plugins"] });
      const successPath = stringProp(props.successPath);
      if (successPath && samePluginPage(pluginId, successPath)) navigate(successPath);
      else setSubmitted(true);
    } catch (error) {
      setSubmitError(safeErrorCode(error, "提交失败"));
    } finally {
      setSubmitting(false);
    }
  }

  if (sourceError)
    return (
      <p className="plugin-inline-error" role="alert">
        {sourceError}
      </p>
    );
  if (fields.length === 0) return <p className="plugin-empty-copy">当前没有可填写的表单字段。</p>;
  return (
    <form className="plugin-form" onSubmit={(event) => void submit(event)}>
      {fields.map((field, index) => {
        const id = stringProp(field.id) ?? `field-${index + 1}`;
        const label = stringProp(field.label) ?? id;
        const type = formFieldType(field);
        const value = values[id];
        const required = field.required === true;
        const disabled = field.disabled === true;
        const placeholder = stringProp(field.placeholder) ?? "";
        const change = (next: FormValue) => setValues((current) => ({ ...current, [id]: next }));
        if (type === "checkbox") {
          return (
            <label className="plugin-form-check" key={id}>
              <input
                type="checkbox"
                checked={value === true}
                required={required}
                disabled={disabled}
                onChange={(event) => change(event.target.checked)}
              />
              <span>{label}</span>
              {typeof field.help === "string" && <small>{field.help}</small>}
            </label>
          );
        }
        if (type === "textarea") {
          return (
            <label key={id}>
              <span>
                {label}
                {required ? " *" : ""}
              </span>
              <textarea
                value={stringValue(value)}
                required={required}
                disabled={disabled}
                placeholder={placeholder}
                onChange={(event) => change(event.target.value)}
              />
              {typeof field.help === "string" && <small>{field.help}</small>}
            </label>
          );
        }
        if (type === "select") {
          return (
            <label key={id}>
              <span>
                {label}
                {required ? " *" : ""}
              </span>
              <select
                value={stringValue(value)}
                required={required}
                disabled={disabled}
                onChange={(event) => change(event.target.value)}
              >
                {!required && <option value="">{placeholder || "请选择"}</option>}
                {formOptions(field, source).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              {typeof field.help === "string" && <small>{field.help}</small>}
            </label>
          );
        }
        return (
          <label key={id}>
            <span>
              {label}
              {required ? " *" : ""}
            </span>
            <input
              type={type === "number" ? "number" : "text"}
              value={type === "number" ? numberValue(value) : stringValue(value)}
              min={typeof field.min === "number" ? field.min : undefined}
              max={typeof field.max === "number" ? field.max : undefined}
              step={typeof field.step === "number" ? field.step : undefined}
              required={required}
              disabled={disabled}
              placeholder={placeholder}
              onChange={(event) => change(type === "number" ? Number(event.target.value) : event.target.value)}
            />
            {typeof field.help === "string" && <small>{field.help}</small>}
          </label>
        );
      })}
      {submitError && (
        <p className="plugin-inline-error" role="alert">
          {submitError}
        </p>
      )}
      {submitted && (
        <p className="plugin-inline-success" role="status">
          已提交。
        </p>
      )}
      <button className="primary-button" type="submit" disabled={submitting || !submitPath}>
        {submitting ? "正在提交…" : (stringProp(props.submitLabel) ?? "提交")}
      </button>
    </form>
  );
}

export function PluginRemoteTable({ pluginId, props }: { pluginId: string; props: JsonObject }) {
  const [rows, setRows] = useState<JsonValue[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(stringProp(props.source)));
  const source = stringProp(props.source);
  const sourcePath = source ? samePluginRoute(pluginId, source) : null;
  const columns = useMemo(() => remoteColumns(props.columns), [props.columns]);
  const empty = stringProp(props.empty) ?? "暂无记录。";
  const refreshMs = Math.max(1_000, Math.min(300_000, Number(props.refreshMs ?? 0) || 0));

  useEffect(() => {
    if (source && !sourcePath) {
      setLoading(false);
      setError("远程表格只能读取当前插件自己的 Route");
      return;
    }
    if (!sourcePath) {
      setLoading(false);
      setRows([]);
      return;
    }
    let timer: number | undefined;
    let controller: AbortController | null = null;
    const clear = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const load = async () => {
      if (document.visibilityState === "hidden") return;
      controller?.abort();
      controller = new AbortController();
      try {
        const payload = await requestJson(sourcePath, controller.signal);
        const next = Array.isArray(payload)
          ? payload
          : isObject(payload) && Array.isArray(payload.rows)
            ? payload.rows
            : [];
        setRows(next);
        setError(null);
      } catch (requestError) {
        if (!controller.signal.aborted) setError(safeErrorCode(requestError, "表格读取失败"));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    const start = () => {
      clear();
      void load();
      if (refreshMs > 0) timer = window.setInterval(() => void load(), refreshMs);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        clear();
        controller?.abort();
      } else {
        start();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    start();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      clear();
      controller?.abort();
    };
  }, [refreshMs, source, sourcePath]);

  if (error)
    return (
      <p className="plugin-inline-error" role="alert">
        {error}
      </p>
    );
  if (loading)
    return (
      <p className="plugin-empty-copy" role="status">
        正在读取…
      </p>
    );
  if (rows.length === 0) return <p className="plugin-empty-copy">{empty}</p>;
  const visibleColumns =
    columns.length > 0 ? columns : Object.keys(isObject(rows[0]) ? rows[0] : {}).map((key) => ({ key, label: key }));
  return (
    <div className="plugin-table-wrap" aria-busy={loading}>
      <table className="plugin-table">
        <thead>
          <tr>
            {visibleColumns.map((column) => (
              <th key={column.key}>{column.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              key={isObject(row) && (typeof row.id === "string" || typeof row.id === "number") ? String(row.id) : index}
            >
              {visibleColumns.map((column) => (
                <td key={column.key}>{displayValue(isObject(row) ? row[column.key] : row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

class PluginRouteFailure extends Error {
  constructor(
    readonly status: number,
    readonly payload: unknown
  ) {
    super("plugin route failed");
  }
}

async function requestJson(path: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(path, {
    method: "GET",
    headers: { accept: "application/json" },
    signal
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new PluginRouteFailure(response.status, payload);
  return payload;
}

function safeErrorCode(error: unknown, fallback: string): string {
  if (error instanceof PluginRouteFailure) {
    const payload = isObject(error.payload) ? error.payload : {};
    return typeof payload.code === "string" ? `${fallback}：${payload.code}` : `${fallback}（${error.status}）`;
  }
  return fallback;
}

export function samePluginRoute(pluginId: string, value: string): string | null {
  if (!value.startsWith("/")) return null;
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin) return null;
    const prefix = `/api/ext/${pluginId}/`;
    if (!url.pathname.startsWith(prefix)) return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

export function samePluginPage(pluginId: string, value: string): boolean {
  if (!value.startsWith("/") || value.startsWith("//")) return false;
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin) return false;
    const pagePath = `/plugins/${pluginId}`;
    return url.pathname === pagePath || url.pathname.startsWith(`${pagePath}/`);
  } catch {
    return false;
  }
}

function seedFormValues(
  current: Record<string, FormValue>,
  fields: Field[],
  defaults: Record<string, JsonValue>
): Record<string, FormValue> {
  const next = { ...current };
  for (const [index, field] of fields.entries()) {
    const id = stringProp(field.id) ?? `field-${index + 1}`;
    if (next[id] !== undefined) continue;
    const initial = defaults[id] ?? field.defaultValue ?? field.value;
    const type = formFieldType(field);
    if (type === "checkbox") next[id] = initial === true;
    else if (type === "number") next[id] = numberValue(initial);
    else next[id] = stringValue(initial);
  }
  return next;
}

function formFieldType(field: Field): "text" | "textarea" | "select" | "number" | "checkbox" {
  const value = field.type;
  return value === "textarea" || value === "select" || value === "number" || value === "checkbox" ? value : "text";
}

function formOptions(field: Field, source: JsonObject | null): Array<{ value: string; label: string }> {
  const dynamic = source && isObject(source.options) ? source.options[String(field.id ?? "")] : undefined;
  const raw = Array.isArray(field.options) ? field.options : Array.isArray(dynamic) ? dynamic : [];
  return raw.flatMap((option) => {
    if (typeof option === "string" || typeof option === "number")
      return [{ value: String(option), label: String(option) }];
    if (!isObject(option)) return [];
    const value = option.value ?? option.id;
    if (typeof value !== "string" && typeof value !== "number") return [];
    return [{ value: String(value), label: stringProp(option.label) ?? String(value) }];
  });
}

function remoteColumns(value: JsonValue | undefined): Array<{ key: string; label: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((column) => {
    if (typeof column === "string") return [{ key: column, label: column }];
    if (!isObject(column) || typeof column.key !== "string") return [];
    return [{ key: column.key, label: stringProp(column.label) ?? column.key }];
  });
}

function normalizeMutationMethod(value: JsonValue | undefined): "POST" | "PATCH" | "PUT" {
  return value === "PATCH" || value === "PUT" ? value : "POST";
}

function stringProp(value: JsonValue | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function stringValue(value: unknown): string {
  return typeof value === "string"
    ? value
    : typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : "";
}

function numberValue(value: unknown): number | "" {
  return typeof value === "number" && Number.isFinite(value) ? value : "";
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function isObject(value: unknown): value is Record<string, JsonValue> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
