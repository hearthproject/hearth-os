import { useEffect, useState } from "react";
import { FolderOpen, X } from "lucide-react";
import { api } from "../lib/api.ts";
import { desktopErrorMessage, hasDesktopBridge, pickFolder } from "../lib/desktop.ts";

interface TempDirIssue {
  message: string;
  tempDir: string | null;
}

export function TempDirModal() {
  const [issue, setIssue] = useState<TempDirIssue | null>(null);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<TempDirIssue>).detail;
      setIssue(detail);
      setPath(detail?.tempDir ?? "");
      setError(null);
    };
    window.addEventListener("hearth:temp-dir-unavailable", handler as EventListener);
    return () => window.removeEventListener("hearth:temp-dir-unavailable", handler as EventListener);
  }, []);

  if (!issue) return null;

  async function browse() {
    setError(null);
    if (!hasDesktopBridge()) {
      setError("当前不是桌面应用，请直接输入临时目录路径。");
      return;
    }
    try {
      const picked = await pickFolder();
      if (picked) setPath(picked);
    } catch (caught) {
      setError(desktopErrorMessage(caught, "无法打开系统文件夹选择器"));
    }
  }

  async function save() {
    const next = path.trim();
    if (!next) {
      setError("请输入临时目录路径");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.updateTempDir(next);
      setIssue(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存临时目录失败");
    } finally {
      setBusy(false);
    }
  }

  async function resetDefault() {
    setBusy(true);
    setError(null);
    try {
      await api.updateTempDir(null);
      setIssue(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "恢复默认临时目录失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation">
      <div className="project-dialog" role="dialog" aria-modal="true" aria-label="设置临时目录" onClick={(e) => e.stopPropagation()}>
        <div className="project-dialog-head">
          <h2>临时目录不可用</h2>
          <button className="icon-button" onClick={() => setIssue(null)} aria-label="关闭"><X size={14} /></button>
        </div>
        <p className="muted" style={{ margin: "0 0 12px" }}>
          {issue.message}
        </p>
        <p className="muted" style={{ margin: "0 0 12px" }}>
          请选择一个可写的临时目录（例如非系统盘路径），Hearth 会将其保存为 <code>HEARTH_TEMP_DIR</code> 覆盖设置。
        </p>
        <label className="project-field">
          <span>临时目录路径</span>
          <div className="project-path-row">
            <input
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="D:\\hearth-tmp"
              spellCheck={false}
            />
            <button type="button" className="ghost-button" onClick={() => void browse()} disabled={busy}>
              <FolderOpen size={14} /> 选择文件夹
            </button>
          </div>
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 16 }}>
          <button type="button" className="ghost-button" onClick={() => void resetDefault()} disabled={busy}>恢复默认</button>
          <button type="button" className="primary-button" onClick={() => void save()} disabled={busy}>{busy ? "保存中…" : "保存"}</button>
        </div>
      </div>
    </div>
  );
}
