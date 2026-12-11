import { mkdirSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import type {
  ExecutorId,
  ExecutorModelBinding,
  ExecutorModelBindingPatch,
  ExecutorModelBindingView,
  ModelProfilePatch,
  ModelProfileRecord,
  ModelProfileView,
  ModelProtocol,
  ModelRegistryView
} from "@hearth/core";
import { resolveContextWindowPolicy, suggestContextWindowTokens } from "@hearth/core";
import { executorModelProtocols as catalogExecutorModelProtocols, executorName, listExecutors } from "./executors.ts";
import { DEFAULT_CONTEXT_WINDOW_TOKENS } from "./model-settings.ts";
import type { CodexProfile } from "@hearth/codex-executor";
import type { HearthStore } from "@hearth/eventlog";
import type { ModelSettings } from "./model-settings.ts";
import { MODEL_PRESETS, normalizeBaseUrl, normalizeProtocol } from "./model-settings.ts";
import type { SecretBox } from "./secrets.ts";

const CHAT_PROFILE_KEY = "model.chatProfileId";
const REGISTRY_UPDATED_KEY = "model.updatedAt";
const CONTEXT_DEFAULTS_MIGRATION_KEY = "model.contextDefaults.v1";
const CONTEXT_WINDOWS_MIGRATION_KEY = "model.contextWindows.v2";
const ALL_PROTOCOLS: ModelProtocol[] = ["openai-chat", "openai-responses", "anthropic-messages", "gemini"];

const LEGACY_EXECUTOR_MODEL_PROTOCOLS: Partial<Record<ExecutorId, ModelProtocol[]>> = {
  native: ALL_PROTOCOLS,
  codex: ["openai-responses"],
  "deepseek-harness": ["openai-chat", "openai-responses", "anthropic-messages"]
};

/** Plugin executors declare model protocols through their contribution catalog. */
function executorModelProtocols(executorId: ExecutorId): ModelProtocol[] {
  return catalogExecutorModelProtocols(executorId) ?? LEGACY_EXECUTOR_MODEL_PROTOCOLS[executorId] ?? [];
}

export class ModelRegistryError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ModelRegistryError";
    this.code = code;
  }
}

export interface ModelRegistryOptions {
  store: HearthStore;
  secretBox: SecretBox;
  codexHome: string;
}

export class ModelRegistry {
  private readonly store: HearthStore;
  private readonly secretBox: SecretBox;
  private readonly codexHome: string;

  constructor(options: ModelRegistryOptions) {
    this.store = options.store;
    this.secretBox = options.secretBox;
    this.codexHome = options.codexHome;
    this.normalizeLegacyContextDefaults();
    this.normalizeKnownContextWindows();
  }

  /**
   * 修复历史默认值漂移：同一模型曾因创建入口不同被写成 128k / 328k 两套上下文。
   * 只在同模型同时存在更大默认值和旧的 128k 默认值时统一，避免协议看起来“改变”了上下文。
   */
  private normalizeLegacyContextDefaults(): void {
    // 一次性迁移：只在历史数据里修掉默认值漂移，之后用户手动改小上下文不会再被启动时覆盖。
    if (this.store.getAppSetting(CONTEXT_DEFAULTS_MIGRATION_KEY) === "done") return;
    const all = this.store.listModelProfiles();
    if (all.length === 0) return;
    const groups = new Map<string, ModelProfileRecord[]>();
    for (const profile of all) {
      const key = `${normalizeBaseUrl(profile.baseUrl).toLowerCase()}|${profile.model.trim().toLowerCase()}`;
      const bucket = groups.get(key) ?? [];
      bucket.push(profile);
      groups.set(key, bucket);
    }
    let changed = false;
    for (const profiles of groups.values()) {
      if (profiles.length < 2) continue;
      const hasFullDefault = profiles.some((profile) =>
        profile.contextWindowTokens === DEFAULT_CONTEXT_WINDOW_TOKENS || profile.contextWindowTokens === 328_000
      );
      if (!hasFullDefault) continue;
      for (const profile of profiles) {
        if (profile.contextWindowTokens !== 128_000) continue;
        this.store.upsertModelProfile({
          ...profile,
          contextWindowTokens: hasFullDefault ? Math.max(...profiles.map((item) => item.contextWindowTokens)) : DEFAULT_CONTEXT_WINDOW_TOKENS,
          updatedAt: new Date().toISOString()
        });
        changed = true;
      }
    }
    if (changed) this.store.setAppSetting(CONTEXT_DEFAULTS_MIGRATION_KEY, "done");
  }

  /**
   * Apply known model windows once. This is what upgrades a legacy
   * deepseek-flash profile from 328K/128K to its real 1M window without
   * touching unrelated models or a deliberately custom value.
   */
  private normalizeKnownContextWindows(): void {
    if (this.store.getAppSetting(CONTEXT_WINDOWS_MIGRATION_KEY) === "done") return;
    const all = this.store.listModelProfiles();
    if (all.length === 0) return;
    let changed = false;
    for (const profile of all) {
      const recommended = suggestContextWindowTokens(profile.model, profile.contextWindowTokens);
      if (recommended === profile.contextWindowTokens) continue;
      const legacyDefault = profile.contextWindowTokens === 128_000
        || profile.contextWindowTokens === 256_000
        || profile.contextWindowTokens === 328_000;
      if (!legacyDefault) continue;
      this.store.upsertModelProfile({
        ...profile,
        contextWindowTokens: recommended,
        updatedAt: new Date().toISOString()
      });
      changed = true;
    }
    if (changed || all.length > 0) this.store.setAppSetting(CONTEXT_WINDOWS_MIGRATION_KEY, "done");
  }

  presets() {
    return MODEL_PRESETS;
  }

  view(): ModelRegistryView {
    const profiles = this.store.listModelProfiles().map((profile) => this.viewProfile(profile));
    const chatProfileId = this.chatProfileId();
    return {
      chatProfileId,
      chatProfile: profiles.find((profile) => profile.id === chatProfileId) ?? null,
      profiles,
      bindings: this.bindingViews(profiles),
      updatedAt: this.store.getAppSetting(REGISTRY_UPDATED_KEY)
    };
  }

  listProfiles(): ModelProfileView[] {
    return this.store.listModelProfiles().map((profile) => this.viewProfile(profile));
  }

  getProfile(id: string): ModelProfileRecord | null {
    return this.store.getModelProfile(id);
  }

  chatProfileId(): string | null {
    const configured = this.store.getAppSetting(CHAT_PROFILE_KEY);
    if (configured && this.store.getModelProfile(configured)) return configured;
    return null;
  }

  setChatProfile(profileId: string | null): void {
    if (profileId && !this.store.getModelProfile(profileId)) {
      throw new ModelRegistryError("MODEL_PROFILE_NOT_FOUND", "找不到这个模型档案");
    }
    if (profileId) {
      this.store.setAppSetting(CHAT_PROFILE_KEY, profileId);
      this.ensureDefaultBindings(profileId);
    }
    else this.store.deleteAppSetting(CHAT_PROFILE_KEY);
    this.touch();
  }

  chatSettings(): ModelSettings | null {
    const id = this.chatProfileId();
    return id ? this.settingsForProfile(id) : null;
  }

  createProfile(patch: ModelProfilePatch): ModelProfileView {
    const now = new Date().toISOString();
    const id = uniqueProfileId(this.store, patch.name ?? patch.model ?? "model");
    const record = this.normalizeProfile({
      id,
      name: patch.name ?? patch.providerName ?? patch.model ?? "未命名模型",
      providerId: patch.providerId ?? "custom",
      providerName: patch.providerName ?? patch.name ?? "自定义服务",
      protocol: patch.protocol ?? "openai-chat",
      baseUrl: patch.baseUrl ?? "",
      model: patch.model ?? "",
      contextWindowTokens: patch.contextWindowTokens ?? suggestContextWindowTokens(patch.model ?? "", DEFAULT_CONTEXT_WINDOW_TOKENS),
      maxOutputTokens: patch.maxOutputTokens ?? 8_000,
      apiKeyCipher: patch.apiKey ? this.secretBox.encrypt(patch.apiKey) : null,
      isLocal: false,
      createdAt: now,
      updatedAt: now
    });
    this.store.upsertModelProfile(record);
    this.touch();
    return this.viewProfile(record);
  }

  updateProfile(id: string, patch: ModelProfilePatch): ModelProfileView {
    const current = this.store.getModelProfile(id);
    if (!current) throw new ModelRegistryError("MODEL_PROFILE_NOT_FOUND", "找不到这个模型档案");
    const nextModel = patch.model !== undefined ? patch.model.trim() : current.model;
    const modelChanged = nextModel !== current.model;
    const record = this.normalizeProfile({
      ...current,
      name: patch.name ?? current.name,
      providerId: patch.providerId ?? current.providerId,
      providerName: patch.providerName ?? current.providerName,
      protocol: patch.protocol !== undefined ? normalizeProtocol(patch.protocol) : current.protocol,
      baseUrl: patch.baseUrl !== undefined ? normalizeBaseUrl(patch.baseUrl) : current.baseUrl,
      model: nextModel,
      contextWindowTokens: patch.contextWindowTokens
        ?? (modelChanged ? suggestContextWindowTokens(nextModel, current.contextWindowTokens) : current.contextWindowTokens),
      maxOutputTokens: patch.maxOutputTokens ?? current.maxOutputTokens,
      apiKeyCipher: patch.apiKey === undefined
        ? current.apiKeyCipher
        : patch.apiKey.trim()
          ? this.secretBox.encrypt(patch.apiKey.trim())
          : null,
      updatedAt: new Date().toISOString()
    });
    this.store.upsertModelProfile(record);
    this.touch();
    return this.viewProfile(record);
  }

  deleteProfile(id: string): void {
    if (!this.store.getModelProfile(id)) {
      throw new ModelRegistryError("MODEL_PROFILE_NOT_FOUND", "找不到这个模型档案");
    }
    const wasChatProfile = this.chatProfileId() === id;
    this.store.deleteModelProfile(id);
    if (wasChatProfile) this.store.deleteAppSetting(CHAT_PROFILE_KEY);
    this.touch();
  }

  bindings(): ExecutorModelBinding[] {
    return this.store.listExecutorModelBindings();
  }

  bindingViews(profiles = this.listProfiles()): ExecutorModelBindingView[] {
    const bindings = new Map(this.bindings().map((binding) => [binding.executorId, binding]));
    return [...new Set([...listExecutors().map((executor) => executor.id), ...bindings.keys()])].map((executorId) => {
      const binding = bindings.get(executorId) ?? {
        executorId,
        profileId: null,
        protocolOverride: null,
        modelOverride: null,
        updatedAt: null
      };
      const profile = binding.profileId ? profiles.find((item) => item.id === binding.profileId) ?? null : null;
      const allowedProtocols = executorModelProtocols(executorId);
      const effectiveProtocol = profile ? binding.protocolOverride ?? profile.protocol : null;
      const effectiveModel = profile ? binding.modelOverride ?? profile.model : null;
      const localEndpoint = Boolean(profile && isLocalModelEndpoint(profile.baseUrl));
      const issue = !profile
        ? null
        : !allowedProtocols.includes(effectiveProtocol as ModelProtocol)
          ? `${executorName(executorId)} 不支持 ${effectiveProtocol} 协议`
          : !profile.baseUrl || !profile.model
            ? "模型档案缺少服务地址或模型名"
            : !profile.hasApiKey && !localEndpoint
              ? "模型档案缺少 API Key"
              : null;
      return {
        ...binding,
        profile,
        effectiveProtocol,
        effectiveModel,
        allowedProtocols,
        protocolLocked: allowedProtocols.length === 1,
        available: Boolean(profile && !issue),
        issue
      };
    });
  }

  saveBinding(executorId: ExecutorId, patch: ExecutorModelBindingPatch): ExecutorModelBindingView {
    const current = this.store.getExecutorModelBinding(executorId);
    const profileId = patch.profileId !== undefined ? patch.profileId : current?.profileId ?? null;
    const profile = profileId ? this.store.getModelProfile(profileId) : null;
    if (profileId && !profile) throw new ModelRegistryError("MODEL_PROFILE_NOT_FOUND", "找不到这个模型档案");
    const protocolOverride = patch.protocolOverride !== undefined
      ? patch.protocolOverride
      : current?.protocolOverride ?? null;
    if (protocolOverride && !executorModelProtocols(executorId).includes(protocolOverride)) {
      throw new ModelRegistryError("PROTOCOL_NOT_SUPPORTED", `${executorName(executorId)} 不支持 ${protocolOverride} 协议`);
    }
    const effectiveProtocol = protocolOverride ?? profile?.protocol ?? null;
    if (profile && effectiveProtocol && !executorModelProtocols(executorId).includes(effectiveProtocol)) {
      throw new ModelRegistryError("PROTOCOL_NOT_SUPPORTED", `${executorName(executorId)} 只支持 ${executorModelProtocols(executorId).join(" / ")}`);
    }
    this.store.setExecutorModelBinding({
      executorId,
      profileId,
      protocolOverride,
      modelOverride: patch.modelOverride !== undefined ? patch.modelOverride?.trim() || null : current?.modelOverride ?? null,
      updatedAt: new Date().toISOString()
    });
    this.touch();
    return this.bindingViews().find((binding) => binding.executorId === executorId) as ExecutorModelBindingView;
  }

  autoBind(executorId: ExecutorId): ExecutorModelBindingView {
    const allowed = executorModelProtocols(executorId);
    const current = this.bindingViews().find((binding) => binding.executorId === executorId);
    if (current?.available) return current;
    const profiles = this.listProfiles().filter((profile) => (profile.hasApiKey || isLocalModelEndpoint(profile.baseUrl)) && !profile.isLocal);
    const chatId = this.chatProfileId();
    const chatProfile = chatId ? profiles.find((profile) => profile.id === chatId) ?? null : null;
    const direct = (chatProfile && allowed.includes(chatProfile.protocol) ? chatProfile : null)
      ?? profiles.find((profile) => allowed.includes(profile.protocol))
      ?? null;
    if (direct) return this.saveBinding(executorId, { profileId: direct.id, protocolOverride: null, modelOverride: null });
    if (executorId === "codex" && chatProfile) {
      return this.saveBinding(executorId, {
        profileId: chatProfile.id,
        protocolOverride: "openai-responses",
        modelOverride: null
      });
    }
    throw new ModelRegistryError("NO_COMPATIBLE_MODEL", `${executorName(executorId)} 没有可用的模型档案，请先配置模型（本地 Ollama 等端点可不填 API Key）`);
  }

  settingsForExecutor(executorId: ExecutorId): ModelSettings | null {
    const binding = this.bindingViews().find((item) => item.executorId === executorId);
    if (!binding?.profile || !binding.available) return null;
    const record = this.store.getModelProfile(binding.profile.id);
    if (!record) return null;
    return {
      providerId: record.providerId,
      providerName: record.providerName,
      protocol: binding.effectiveProtocol ?? record.protocol,
      baseUrl: record.baseUrl,
      model: binding.effectiveModel ?? record.model,
      contextWindowTokens: record.contextWindowTokens,
      maxOutputTokens: record.maxOutputTokens,
      apiKey: record.apiKeyCipher ? this.secretBox.decrypt(record.apiKeyCipher) : "",
      updatedAt: record.updatedAt
    };
  }

  settingsForProfile(id: string): ModelSettings | null {
    const record = this.store.getModelProfile(id);
    if (!record) return null;
    return {
      providerId: record.providerId,
      providerName: record.providerName,
      protocol: record.protocol,
      baseUrl: record.baseUrl,
      model: record.model,
      contextWindowTokens: record.contextWindowTokens,
      maxOutputTokens: record.maxOutputTokens,
      apiKey: record.apiKeyCipher ? this.secretBox.decrypt(record.apiKeyCipher) : "",
      updatedAt: record.updatedAt
    };
  }

  settingsForExecutorOrChat(executorId: ExecutorId): ModelSettings | null {
    // Compatibility name retained for existing callers. Executor bindings are
    // now the only runtime model source; the legacy chat profile must not leak
    // into any executor's health, context policy, or task execution.
    return this.settingsForExecutor(executorId);
  }

  codexProfile(): CodexProfile | null {
    const settings = this.settingsForExecutor("codex");
    if (!settings || settings.protocol !== "openai-responses") return null;
    const configPath = join(this.codexHome, "config.toml");
    mkdirSync(this.codexHome, { recursive: true });
    const envKey = "HEARTH_CODEX_API_KEY";
    const policy = resolveContextWindowPolicy(settings);
    writeFileSync(configPath, [
      `model = ${tomlString(settings.model)}`,
      `model_context_window = ${policy.contextWindowTokens}`,
      `model_max_output_tokens = ${policy.maxOutputTokens}`,
      `model_auto_compact_token_limit = ${policy.compactThresholdTokens}`,
      'model_provider = "hearth"',
      "",
      "[model_providers.hearth]",
      `name = ${tomlString(settings.providerName)}`,
      `base_url = ${tomlString(settings.baseUrl)}`,
      `env_key = "${envKey}"`,
      'wire_api = "responses"',
      ""
    ].join("\n"), { encoding: "utf8", mode: 0o600 });
    return {
      codexHome: this.codexHome,
      configPath,
      model: settings.model,
      providerId: "hearth",
      providerName: settings.providerName,
      baseUrl: settings.baseUrl,
      wireApi: "responses",
      envKey,
      envKeyPresent: Boolean(settings.apiKey),
      envKeySource: settings.apiKey ? "process" : "missing",
      authSource: settings.apiKey ? "provider-env" : "missing",
      canRun: Boolean(settings.apiKey),
      issues: settings.apiKey ? [] : ["Codex 模型档案缺少 API Key"],
      contextWindowTokens: policy.contextWindowTokens,
      maxOutputTokens: policy.maxOutputTokens,
      autoCompactTokenLimit: policy.compactThresholdTokens
    };
  }

  codexEnv(): Record<string, string> {
    const settings = this.settingsForExecutor("codex");
    return settings?.apiKey ? { HEARTH_CODEX_API_KEY: settings.apiKey, CODEX_HOME: this.codexHome } : {};
  }

  importLegacy(settings: ModelSettings): ModelProfileView | null {
    if (!settings.baseUrl || !settings.model) return null;
    const existing = this.store.listModelProfiles().find((profile) =>
      profile.providerId === settings.providerId
      && profile.baseUrl === settings.baseUrl
      && profile.model === settings.model
      && profile.protocol === settings.protocol
    );
    if (existing) {
      this.setChatProfile(existing.id);
      return this.viewProfile(existing);
    }
    const created = this.createProfile({
      name: `${settings.providerName} / ${settings.model}`,
      providerId: settings.providerId,
      providerName: settings.providerName,
      protocol: settings.protocol,
      baseUrl: settings.baseUrl,
      model: settings.model,
      ...(settings.apiKey ? { apiKey: settings.apiKey } : {})
    });
    this.setChatProfile(created.id);
    return created;
  }

  private ensureDefaultBindings(profileId: string): void {
    if (!this.store.getExecutorModelBinding("native")) {
      this.store.setExecutorModelBinding({
        executorId: "native",
        profileId,
        protocolOverride: null,
        modelOverride: null,
        updatedAt: new Date().toISOString()
      });
    }
    if (!this.store.getExecutorModelBinding("codex")) {
      const profile = this.store.getModelProfile(profileId);
      if (profile?.protocol === "openai-responses") {
        this.store.setExecutorModelBinding({
          executorId: "codex",
          profileId,
          protocolOverride: "openai-responses",
          modelOverride: null,
          updatedAt: new Date().toISOString()
        });
      }
    }
  }

  private normalizeProfile(record: ModelProfileRecord): ModelProfileRecord {
    if (!record.name.trim()) throw new ModelRegistryError("INVALID_MODEL_PROFILE", "请填写模型档案名称");
    if (!record.baseUrl) throw new ModelRegistryError("INVALID_MODEL_PROFILE", "请填写服务地址");
    return {
      ...record,
      name: record.name.trim(),
      providerId: record.providerId.trim() || "custom",
      providerName: record.providerName.trim() || record.name.trim(),
      protocol: normalizeProtocol(record.protocol),
      baseUrl: normalizeBaseUrl(record.baseUrl),
      model: record.model.trim(),
      contextWindowTokens: tokenLimit(record.contextWindowTokens, DEFAULT_CONTEXT_WINDOW_TOKENS, 4_096, 10_000_000),
      maxOutputTokens: tokenLimit(record.maxOutputTokens, 8_000, 256, 1_000_000),
      isLocal: false
    };
  }

  private viewProfile(record: ModelProfileRecord): ModelProfileView {
    const apiKey = record.apiKeyCipher ? this.secretBox.decrypt(record.apiKeyCipher) : "";
    return {
      id: record.id,
      name: record.name,
      providerId: record.providerId,
      providerName: record.providerName,
      protocol: record.protocol,
      baseUrl: record.baseUrl,
      model: record.model,
      contextWindowTokens: record.contextWindowTokens,
      maxOutputTokens: record.maxOutputTokens,
      hasApiKey: Boolean(apiKey),
      apiKeyMasked: maskKey(apiKey),
      isLocal: record.isLocal,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    };
  }

  private touch(): void {
    this.store.setAppSetting(REGISTRY_UPDATED_KEY, new Date().toISOString());
  }
}

function isLocalModelEndpoint(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    if (hostname === "localhost" || hostname === "::1" || hostname.endsWith(".local")) return true;
    const version = isIP(hostname);
    if (version === 4) {
      const parts = hostname.split(".").map(Number);
      const first = parts[0] ?? -1;
      const second = parts[1] ?? -1;
      return first === 10
        || first === 127
        || (first === 169 && second === 254)
        || (first === 172 && second >= 16 && second <= 31)
        || (first === 192 && second === 168);
    }
    return version === 6 && (hostname === "::1" || hostname.startsWith("fe80:") || hostname.startsWith("fc") || hostname.startsWith("fd"));
  } catch {
    return false;
  }
}

function uniqueProfileId(store: HearthStore, label: string): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "model";
  let id = base;
  let index = 2;
  while (store.getModelProfile(id)) id = `${base}-${index++}`;
  return id;
}

function maskKey(key: string): string | null {
  if (!key) return null;
  if (key.length <= 8) return "********";
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

function tokenLimit(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.trunc(value)))
    : fallback;
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}
