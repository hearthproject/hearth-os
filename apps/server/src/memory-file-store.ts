import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type {
  MemoryConflict,
  MemoryConsolidationRun,
  MemoryForgetReceipt,
  MemoryForgetTombstone,
  MemoryKind,
  MemoryRecall,
  MemoryRecord,
  MemorySettings,
  MemoryVersion
} from "@hearth/core";

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

const KIND_DIR: Record<MemoryKind, string> = {
  fact: "facts",
  preference: "preferences",
  project: "projects",
  commitment: "commitments",
  experience: "experiences",
  method: "methods"
};

const DEFAULT_SETTINGS: MemorySettings = {
  autoCapture: "experience",
  maxItems: 6,
  maxChars: 3000,
  allowSensitive: false,
  preferenceCapture: "review",
  alwaysOnMaxItems: 3,
  alwaysOnMaxChars: 1200,
  chatMaxItems: 4,
  taskMaxItems: 6,
  feedbackEnabled: true,
  methodAutoLearn: false,
  updatedAt: new Date(0).toISOString()
};

export interface MemoryFileEntry {
  path: string;
  mtimeMs: number;
  size: number;
  sha256: string;
}

export interface MemoryFileManifest {
  version: 1;
  updatedAt: string;
  entries: Record<string, MemoryFileEntry>;
}

export interface MemoryFileSnapshot {
  settings: MemorySettings;
  memories: MemoryRecord[];
  versions: MemoryVersion[];
  conflicts: MemoryConflict[];
  recalls: MemoryRecall[];
  forgets: MemoryForgetReceipt[];
  tombstones: MemoryForgetTombstone[];
  consolidations: MemoryConsolidationRun[];
  manifest: MemoryFileManifest;
  quarantined: string[];
}

export interface MemoryMigrationMarker {
  version: 1;
  migratedAt: string;
  source: string;
  counts: Record<string, number>;
}

function sha256File(path: string): string {
  return "sha256:" + createHash("sha256").update(readFileSync(path)).digest("hex");
}

function safeId(id: string): string {
  const normalized = id.trim().replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!normalized || normalized === "." || normalized === "..") return randomUUID();
  return normalized;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function frontmatterOf(data: Record<string, unknown>, body: string): string {
  const yaml = stringifyYaml(data, { lineWidth: 0 }).trimEnd();
  return `---\n${yaml}\n---\n\n${body.trimEnd()}\n`;
}

function parseFrontmatter(text: string): { data: Record<string, unknown>; body: string } {
  const match = FRONTMATTER.exec(text);
  if (!match) throw new Error("缺少 YAML frontmatter");
  const parsed = parseYaml(match[1] ?? "");
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("frontmatter 必须是对象");
  }
  return { data: parsed as Record<string, unknown>, body: (match[2] ?? "").trim() };
}

function memoryToFrontmatter(memory: MemoryRecord): Record<string, unknown> {
  const { content: _content, filePath: _filePath, ...rest } = memory;
  return {
    ...rest,
    source: memory.source,
    tags: memory.tags,
    updatedAt: memory.updatedAt,
    createdAt: memory.createdAt
  };
}

function versionToFrontmatter(version: MemoryVersion): Record<string, unknown> {
  const { content: _content, ...rest } = version;
  return { ...rest, source: version.source, tags: version.tags };
}

function conflictToFrontmatter(conflict: MemoryConflict): Record<string, unknown> {
  const { note: _note, ...rest } = conflict;
  return rest;
}

function versionFromMemory(memory: MemoryRecord, reason: string): MemoryVersion {
  return {
    id: randomUUID(),
    memoryId: memory.id,
    version: memory.version,
    content: memory.content,
    status: memory.status,
    source: memory.source,
    confidence: memory.confidence,
    sensitivity: memory.sensitivity,
    tier: memory.tier,
    originClass: memory.originClass,
    sourceKind: memory.sourceKind,
    sourceRef: memory.sourceRef,
    sessionId: memory.sessionId,
    trust: memory.trust,
    taint: memory.taint,
    importance: memory.importance,
    retention: memory.retention,
    supersessionKey: memory.supersessionKey,
    contentHash: memory.contentHash,
    lastVerifiedAt: memory.lastVerifiedAt,
    expiresAt: memory.expiresAt,
    allowRecall: memory.allowRecall,
    scope: memory.scope,
    tags: memory.tags,
    reason,
    createdAt: memory.updatedAt
  };
}

export class MemoryFileError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "MemoryFileError";
    this.code = code;
  }
}

export class MemoryFileStore {
  readonly root: string;
  private readonly clock: () => Date;

  constructor(root: string, clock: () => Date = () => new Date()) {
    this.root = root;
    this.clock = clock;
  }

  ensureLayout(): void {
    for (const dir of [
      this.root,
      join(this.root, "entries"),
      ...Object.values(KIND_DIR).map((kind) => join(this.root, "entries", kind)),
      join(this.root, "versions"),
      join(this.root, "conflicts"),
      join(this.root, "recalls"),
      join(this.root, "forgets"),
      join(this.root, "tombstones"),
      join(this.root, "consolidations"),
      join(this.root, "method-trials"),
      join(this.root, "quarantine")
    ]) {
      mkdirSync(dir, { recursive: true });
    }
    const readme = join(this.root, "README.md");
    if (!existsSync(readme)) {
      writeFileSync(readme, [
        "# Hearth 记忆文件",
        "",
        "这里的 Markdown 文件是记忆的唯一真源；数据库只保存可重建的检索索引。",
        "",
        "- `entries/<类型>/<id>.md`：当前记忆，frontmatter 是元数据，正文是内容。",
        "- `versions/<id>/v<version>.md`：历史版本，只追加。",
        "- `conflicts`、`recalls`、`forgets`、`tombstones`、`consolidations`、`method-trials`：审计与治理记录。",
        "- 直接修改正文会被当作“用户纠正”，重启或点“重建索引”后生效。",
        "- 删除条目文件会被当作“遗忘”；格式错误会进入 `quarantine/`，不会删除原文件。",
        "",
        "重新扫描：`POST /api/memory/reindex`，或在“记忆”页点击“重建索引”。"
      ].join("\n"), "utf8");
    }
    if (!existsSync(join(this.root, "settings.json"))) {
      this.writeSettings(this.defaultSettings());
    }
  }

  defaultSettings(): MemorySettings {
    return { ...DEFAULT_SETTINGS, updatedAt: this.clock().toISOString() };
  }

  entryPath(memory: Pick<MemoryRecord, "id" | "kind">): string {
    return join(this.root, "entries", KIND_DIR[memory.kind], `${safeId(memory.id)}.md`);
  }

  versionPath(memoryId: string, version: number): string {
    return join(this.root, "versions", safeId(memoryId), `v${version}.md`);
  }

  conflictPath(id: string): string {
    return join(this.root, "conflicts", `${safeId(id)}.md`);
  }

  recallPath(createdAt: string): string {
    return join(this.root, "recalls", `${createdAt.slice(0, 7)}.jsonl`);
  }

  forgetPath(id: string): string {
    return join(this.root, "forgets", `${safeId(id)}.json`);
  }

  tombstonePath(contentHash: string): string {
    return join(this.root, "tombstones", `${safeId(contentHash.replace(/^sha256:/, "sha256-"))}.md`);
  }

  consolidationPath(id: string): string {
    return join(this.root, "consolidations", `${safeId(id)}.md`);
  }

  settingsPath(): string {
    return join(this.root, "settings.json");
  }

  markerPath(): string {
    return join(this.root, ".migration.json");
  }

  manifestPath(): string {
    return join(this.root, ".manifest.json");
  }

  hasEntries(): boolean {
    return this.listEntryPaths().length > 0;
  }

  hasMarker(): boolean {
    return existsSync(this.markerPath());
  }

  readMarker(): MemoryMigrationMarker | null {
    if (!existsSync(this.markerPath())) return null;
    try {
      return JSON.parse(readFileSync(this.markerPath(), "utf8")) as MemoryMigrationMarker;
    } catch {
      return null;
    }
  }

  writeMarker(marker: MemoryMigrationMarker): void {
    this.writeJson(this.markerPath(), marker);
  }

  writeMemory(memory: MemoryRecord, previousPath?: string | null): string {
    const path = this.entryPath(memory);
    const content = frontmatterOf(memoryToFrontmatter(memory), memory.content);
    this.writeAtomic(path, content);
    if (previousPath && previousPath !== path && existsSync(previousPath)) {
      rmSync(previousPath, { force: true });
    }
    memory.filePath = path;
    return path;
  }

  writeVersion(version: MemoryVersion): string {
    const path = this.versionPath(version.memoryId, version.version);
    this.writeAtomic(path, frontmatterOf(versionToFrontmatter(version), version.content));
    return path;
  }

  writeConflict(conflict: MemoryConflict): string {
    const path = this.conflictPath(conflict.id);
    this.writeAtomic(path, frontmatterOf(conflictToFrontmatter(conflict), conflict.note));
    return path;
  }

  appendRecall(recall: MemoryRecall): void {
    mkdirSync(dirname(this.recallPath(recall.createdAt)), { recursive: true });
    const line = JSON.stringify(recall) + "\n";
    if (existsSync(this.recallPath(recall.createdAt))) {
      writeFileSync(this.recallPath(recall.createdAt), line, { flag: "a" });
    } else {
      writeFileSync(this.recallPath(recall.createdAt), line, "utf8");
    }
  }

  appendMethodTrial(event: {
    memoryId: string;
    decision: "trial" | "adopt" | "revert";
    fromTier: string;
    toTier: string;
    at: string;
  }): void {
    const path = join(this.root, "method-trials", `${safeId(event.memoryId)}.jsonl`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(event) + "\n", { flag: "a" });
  }

  writeSettings(settings: MemorySettings): void {
    this.writeJson(this.settingsPath(), settings);
  }

  writeForget(receipt: MemoryForgetReceipt): string {
    const path = this.forgetPath(receipt.id);
    this.writeJson(path, receipt);
    return path;
  }

  writeTombstone(tombstone: MemoryForgetTombstone): string {
    const path = this.tombstonePath(tombstone.contentHash);
    this.writeAtomic(path, frontmatterOf(tombstone as unknown as Record<string, unknown>, ""));
    return path;
  }

  writeConsolidation(run: MemoryConsolidationRun): string {
    const path = this.consolidationPath(run.id);
    this.writeAtomic(path, frontmatterOf(run as unknown as Record<string, unknown>, run.report));
    return path;
  }

  removeEntry(memoryId: string): void {
    for (const path of this.listEntryPaths()) {
      if (basename(path) === `${safeId(memoryId)}.md`) rmSync(path, { force: true });
    }
  }

  quarantine(path: string, error: unknown): string {
    const target = join(this.root, "quarantine", `${basename(path)}-${this.clock().getTime()}.md`);
    mkdirSync(dirname(target), { recursive: true });
    try {
      renameSync(path, target);
    } catch {
      writeFileSync(target + ".error.txt", String(error), "utf8");
    }
    return target;
  }

  readSnapshot(): MemoryFileSnapshot {
    this.ensureLayout();
    const quarantined: string[] = [];
    const memories: MemoryRecord[] = [];
    for (const path of this.listEntryPaths()) {
      try {
        const memory = this.readMemoryFile(path);
        if (memory.externalEdited) {
          const version = versionFromMemory(memory, "用户手改文件");
          this.writeVersion(version);
          this.writeMemory(memory, path);
        }
        delete memory.externalEdited;
        memories.push(memory);
      } catch (error) {
        quarantined.push(this.quarantine(path, error));
      }
    }
    const versions: MemoryVersion[] = [];
    for (const path of this.listFiles(join(this.root, "versions"), ".md")) {
      try {
        versions.push(this.readVersionFile(path));
      } catch (error) {
        quarantined.push(this.quarantine(path, error));
      }
    }
    const conflicts: MemoryConflict[] = [];
    for (const path of this.listFiles(join(this.root, "conflicts"), ".md")) {
      try {
        conflicts.push(this.readConflictFile(path));
      } catch (error) {
        quarantined.push(this.quarantine(path, error));
      }
    }
    const recalls: MemoryRecall[] = [];
    for (const path of this.listFiles(join(this.root, "recalls"), ".jsonl")) {
      for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          recalls.push(JSON.parse(line) as MemoryRecall);
        } catch {
          // A single broken append-only line must not hide the rest of the journal.
        }
      }
    }
    const forgets: MemoryForgetReceipt[] = [];
    for (const path of this.listFiles(join(this.root, "forgets"), ".json")) {
      try {
        forgets.push(JSON.parse(readFileSync(path, "utf8")) as MemoryForgetReceipt);
      } catch (error) {
        quarantined.push(this.quarantine(path, error));
      }
    }
    const tombstones: MemoryForgetTombstone[] = [];
    for (const path of this.listFiles(join(this.root, "tombstones"), ".md")) {
      try {
        const { data } = parseFrontmatter(readFileSync(path, "utf8"));
        tombstones.push(data as unknown as MemoryForgetTombstone);
      } catch (error) {
        quarantined.push(this.quarantine(path, error));
      }
    }
    const consolidations: MemoryConsolidationRun[] = [];
    for (const path of this.listFiles(join(this.root, "consolidations"), ".md")) {
      try {
        const { data, body } = parseFrontmatter(readFileSync(path, "utf8"));
        consolidations.push({ ...(data as unknown as MemoryConsolidationRun), report: body });
      } catch (error) {
        quarantined.push(this.quarantine(path, error));
      }
    }
    const settings = this.readSettings();
    const manifest = this.writeManifest();
    return { settings, memories, versions, conflicts, recalls, forgets, tombstones, consolidations, manifest, quarantined };
  }

  readSettings(): MemorySettings {
    if (!existsSync(this.settingsPath())) return this.defaultSettings();
    try {
      const raw = JSON.parse(readFileSync(this.settingsPath(), "utf8")) as Partial<MemorySettings>;
      return {
        ...this.defaultSettings(),
        ...raw,
        autoCapture: raw.autoCapture === "off" ? "off" : "experience",
        maxItems: asNumber(raw.maxItems, DEFAULT_SETTINGS.maxItems),
        maxChars: asNumber(raw.maxChars, DEFAULT_SETTINGS.maxChars),
        allowSensitive: raw.allowSensitive === true,
        preferenceCapture: raw.preferenceCapture === "off" ? "off" : "review",
        alwaysOnMaxItems: asNumber(raw.alwaysOnMaxItems, DEFAULT_SETTINGS.alwaysOnMaxItems ?? 3),
        alwaysOnMaxChars: asNumber(raw.alwaysOnMaxChars, DEFAULT_SETTINGS.alwaysOnMaxChars ?? 1200),
        chatMaxItems: asNumber(raw.chatMaxItems, DEFAULT_SETTINGS.chatMaxItems ?? 4),
        taskMaxItems: asNumber(raw.taskMaxItems, DEFAULT_SETTINGS.taskMaxItems ?? 6),
        feedbackEnabled: raw.feedbackEnabled !== false,
        methodAutoLearn: raw.methodAutoLearn === true,
        updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : this.clock().toISOString()
      };
    } catch {
      return this.defaultSettings();
    }
  }

  writeManifest(): MemoryFileManifest {
    const entries: Record<string, MemoryFileEntry> = {};
    const now = this.clock().toISOString();
    for (const path of this.listEntryPaths()) {
      const stat = statSync(path);
      entries[relative(this.root, path).replaceAll("\\", "/")] = {
        path,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        sha256: sha256File(path)
      };
    }
    const manifest: MemoryFileManifest = { version: 1, updatedAt: now, entries };
    this.writeJson(this.manifestPath(), manifest);
    return manifest;
  }

  readManifest(): MemoryFileManifest | null {
    if (!existsSync(this.manifestPath())) return null;
    try {
      return JSON.parse(readFileSync(this.manifestPath(), "utf8")) as MemoryFileManifest;
    } catch {
      return null;
    }
  }

  private readMemoryFile(path: string): MemoryRecord & { externalEdited?: boolean } {
    const { data, body } = parseFrontmatter(readFileSync(path, "utf8"));
    const kind = asString(data.kind, "fact") as MemoryKind;
    if (!KIND_DIR[kind]) throw new MemoryFileError("INVALID_KIND", "未知的记忆类型：" + kind);
    const content = body.trim();
    if (!content) throw new MemoryFileError("EMPTY_CONTENT", "记忆正文为空");
    const source = asRecord(data.source);
    if (!asString(source.label)) throw new MemoryFileError("MISSING_SOURCE", "记忆缺少来源标签");
    const now = this.clock().toISOString();
    const contentHash = "sha256:" + createHash("sha256").update(content).digest("hex");
    const storedHash = asNullableString(data.contentHash);
    const externalEdited = Boolean(storedHash && storedHash !== contentHash);
    return {
      id: asString(data.id) || randomUUID(),
      kind,
      status: asString(data.status, "active") as MemoryRecord["status"],
      content,
      subjectKey: asString(data.subjectKey, "general") || "general",
      scope: asString(data.scope, "global") || "global",
      tags: asStringArray(data.tags),
      source: externalEdited
        ? { type: "user", id: null, label: "用户手改", excerpt: null }
        : {
          type: asString(source.type, "user") as MemoryRecord["source"]["type"],
          id: asNullableString(source.id),
          label: asString(source.label),
          excerpt: asNullableString(source.excerpt)
        },
      confidence: externalEdited ? "high" : asString(data.confidence, "medium") as MemoryRecord["confidence"],
      sensitivity: asString(data.sensitivity, "normal") as MemoryRecord["sensitivity"],
      tier: asString(data.tier, "episodic") as MemoryRecord["tier"],
      originClass: externalEdited ? "user" : asString(data.originClass, "user") as MemoryRecord["originClass"],
      sourceKind: externalEdited ? "user_edit" : asString(data.sourceKind, "user"),
      sourceRef: externalEdited ? path : asString(data.sourceRef, "file"),
      sessionId: asNullableString(data.sessionId),
      trust: externalEdited ? "high" : asString(data.trust, "high") as MemoryRecord["trust"],
      taint: asString(data.taint, "clean") as MemoryRecord["taint"],
      importance: asNumber(data.importance, 0.5),
      retention: asString(data.retention, "30d") as MemoryRecord["retention"],
      supersessionKey: asNullableString(data.supersessionKey),
      contentHash,
      lastVerifiedAt: externalEdited ? now : asNullableString(data.lastVerifiedAt),
      expiresAt: asNullableString(data.expiresAt),
      allowRecall: data.allowRecall !== false,
      version: externalEdited ? asNumber(data.version, 1) + 1 : asNumber(data.version, 1),
      supersedesId: asNullableString(data.supersedesId),
      derivedFromId: asNullableString(data.derivedFromId),
      validUntil: asNullableString(data.validUntil),
      createdAt: asString(data.createdAt, now),
      updatedAt: externalEdited ? now : asString(data.updatedAt, now),
      lastRecalledAt: asNullableString(data.lastRecalledAt),
      recallCount: asNumber(data.recallCount, 0),
      filePath: path,
      feedbackScore: asNumber(data.feedbackScore, 0),
      feedbackAt: asNullableString(data.feedbackAt),
      externalEdited
    };
  }

  private readVersionFile(path: string): MemoryVersion {
    const { data, body } = parseFrontmatter(readFileSync(path, "utf8"));
    const source = asRecord(data.source);
    if (!asString(data.memoryId)) throw new MemoryFileError("MISSING_MEMORY_ID", "版本缺少 memoryId");
    return {
      id: asString(data.id) || randomUUID(),
      memoryId: asString(data.memoryId),
      version: asNumber(data.version, 1),
      content: body.trim(),
      status: asString(data.status, "active") as MemoryVersion["status"],
      source: {
        type: asString(source.type, "user") as MemoryVersion["source"]["type"],
        id: asNullableString(source.id),
        label: asString(source.label, "文件"),
        excerpt: asNullableString(source.excerpt)
      },
      confidence: asString(data.confidence, "medium") as MemoryVersion["confidence"],
      sensitivity: asString(data.sensitivity, "normal") as MemoryVersion["sensitivity"],
      tier: asString(data.tier, "episodic") as MemoryVersion["tier"],
      originClass: asString(data.originClass, "user") as MemoryVersion["originClass"],
      sourceKind: asString(data.sourceKind, "user"),
      sourceRef: asString(data.sourceRef, "file"),
      sessionId: asNullableString(data.sessionId),
      trust: asString(data.trust, "high") as MemoryVersion["trust"],
      taint: asString(data.taint, "clean") as MemoryVersion["taint"],
      importance: asNumber(data.importance, 0.5),
      retention: asString(data.retention, "30d") as MemoryVersion["retention"],
      supersessionKey: asNullableString(data.supersessionKey),
      contentHash: asString(data.contentHash, "sha256:" + createHash("sha256").update(body.trim()).digest("hex")),
      lastVerifiedAt: asNullableString(data.lastVerifiedAt),
      expiresAt: asNullableString(data.expiresAt),
      allowRecall: data.allowRecall !== false,
      scope: asString(data.scope, "global"),
      tags: asStringArray(data.tags),
      reason: asString(data.reason, "文件版本"),
      createdAt: asString(data.createdAt, this.clock().toISOString())
    };
  }

  private readConflictFile(path: string): MemoryConflict {
    const { data, body } = parseFrontmatter(readFileSync(path, "utf8"));
    return {
      id: asString(data.id) || basename(path, ".md"),
      subjectKey: asString(data.subjectKey),
      memoryIds: asStringArray(data.memoryIds),
      status: asString(data.status, "pending") as MemoryConflict["status"],
      resolution: (data.resolution ?? null) as MemoryConflict["resolution"],
      note: body.trim(),
      createdAt: asString(data.createdAt, this.clock().toISOString()),
      resolvedAt: asNullableString(data.resolvedAt)
    };
  }

  private listEntryPaths(): string[] {
    return this.listFiles(join(this.root, "entries"), ".md");
  }

  private listFiles(root: string, suffix: string): string[] {
    if (!existsSync(root)) return [];
    const result: string[] = [];
    const visit = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) visit(path);
        else if (entry.isFile() && entry.name.endsWith(suffix)) result.push(path);
      }
    };
    visit(root);
    return result;
  }

  private writeJson(path: string, value: unknown): void {
    mkdirSync(dirname(path), { recursive: true });
    this.writeAtomic(path, JSON.stringify(value, null, 2) + "\n");
  }

  private writeAtomic(path: string, content: string): void {
    mkdirSync(dirname(path), { recursive: true });
    const temp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
    writeFileSync(temp, content, "utf8");
    renameSync(temp, path);
  }
}
