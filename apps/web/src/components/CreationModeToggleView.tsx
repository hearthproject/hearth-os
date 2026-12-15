import type { PluginModeView } from "../lib/api.ts";

interface CreationModeToggleViewProps {
  modes: PluginModeView[];
  capabilityMode: string | undefined;
  onToggle: (next: "standard" | "creation") => void;
}

/**
 * Presentational mode switch.
 *
 * Both modes come from the plugin generation (`hearth.mode.*`), so a profile
 * that removes a mode simply stops offering it here.
 */
export function CreationModeToggleView({ modes, capabilityMode, onToggle }: CreationModeToggleViewProps) {
  const current = capabilityMode ?? "standard";
  const creation = current === "creation";
  const standard = modes.find((mode) => mode.id === "standard");
  const creationMode = modes.find((mode) => mode.id === "creation");
  const label = modes.find((mode) => mode.id === current)?.displayName
    ?? (creation ? "创造模式" : "标准模式");
  const next = creation ? "standard" : "creation";
  const disabled = !standard || !creationMode;

  return (
    <div className="composer-capability-mode">
      <button
        type="button"
        className={`composer-agent-mode${creation ? " team" : ""}${disabled ? " unavailable" : ""}`}
        onClick={() => onToggle(next)}
        disabled={disabled}
        aria-pressed={creation}
        title={creation
          ? "创造模式：可以用一句话改造 Hearth 自身。点击切回标准模式。"
          : disabled
            ? "当前 profile 未安装创造模式插件"
            : "标准模式：只使用已安装能力。点击切换到创造模式。"}
      >
        <span className="composer-capability-mode-icon" aria-hidden="true">✳</span>
        <span>{label}</span>
      </button>
      {creation && (
        <span className="composer-capability-mode-note">
          一句话可以改造 Hearth 自身；改动走 operation 账本，probe 失败自动回滚。
        </span>
      )}
    </div>
  );
}
