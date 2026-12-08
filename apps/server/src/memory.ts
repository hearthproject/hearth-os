import { isEvaluationMemory } from "./draft-intent.ts";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { MemoryConflict, MemoryConsolidationGroup, MemoryConsolidationRun, MemoryForgetReceipt, MemoryForgetTombstone, MemoryKind, MemoryRecall, MemoryRecord, MemoryRetention, MemorySensitivity, MemorySettings, MemoryTier, MemoryVersion } from "@hearth/core";
import type { HearthService } from "./service.ts";
import { consolidationReport, planMemoryConsolidation } from "./memory-consolidation.ts";
import { MemoryFileStore } from "./memory-file-store.ts";
import { migrateMemoryToFiles, readMemoryMigration, readMigrationReport } from "./memory-migration.ts";
import { localTextVector, memoryDecayFactor, reciprocalRankFusion, vectorCosine } from "./memory-recall.ts";
import { cosineSimilarity } from "./library/embedding.ts";
import { MemoryEmbeddingCache } from "./memory-embedding-cache.ts";
import { DEFAULT_MEMORY_SETTINGS, MemoryError, projectMemoryScope } from "./memory-types.ts";
import type { CreateMemoryInput, CorrectMemoryInput, MemorySettingsPatch, MemoryServiceOptions, ConsolidationInput, RecallInput, RecallConversationInput, SemanticRecallContext, RecallResult, MemoryForgetPreview, ForgetSourceInput, MemorySnapshot } from "./memory-types.ts";
import { normalize, uniqueStrings, clamp, defaultOriginClass, defaultTrust, memoryContentHash, termsOf, termWeightsFor, recallSensitivityAllowed, memoryScopeAllowed, tierRank, alwaysOnReason, explainEligibility, isEphemeralMemory, dedupeRecallItems, scoreMemory, appendProvenance, buildContextPack, structuredLesson } from "./memory-helpers.ts";
export * from "./memory-types.ts";


export class MemoryService {
  private readonly service: HearthService;
  private readonly clock: () => Date;
  private readonly files: MemoryFileStore;
  private readonly storage: "files" | "database";
  private readonly embeddings: MemoryEmbeddingCache;

  constructor(service: HearthService, clock: () => Date = () => new Date(), options: MemoryServiceOptions = {}) {
    this.service = service;
    this.clock = clock;
    const dbPath = service.store.path;
    const memoryDir = options.memoryDir ?? (dbPath === ":memory:"
      ? join(tmpdir(), "hearth-memory-" + service.store.instanceId)
      : join(dirname(dbPath), "memory"));
    this.files = new MemoryFileStore(memoryDir, clock);
    this.storage = options.storage ?? "files";
    this.embeddings = new MemoryEmbeddingCache(
      this.files.root,
      options.embeddingProvider ?? null,
      (limit) => this.service.store.listMemories({ status: "active", limit })
    );
    if (this.storage === "files") this.ensureFileStorage();
    void this.embeddings.warm();
  }

  /** The canonical Markdown directory. */
  storageRoot(): string {
    return this.files.root;
  }

  private ensureFileStorage(): void {
    this.files.ensureLayout();
    const migration = migrateMemoryToFiles(this.service.store, this.files, { clock: this.clock });
    if (migration.migrated) {
      // The index rebuild below will attach file paths and make files authoritative.
    }
    this.reindex();
  }

  /** Rebuild the SQLite index from the Markdown files. Files win on every conflict. */
  reindex(): { memories: number; versions: number; conflicts: number; recalls: number; quarantined: number } {
    const snapshot = this.files.readSnapshot();
    // A file the user deleted is a forget request. Keep a tombstone so a later
    // automatic extraction cannot silently resurrect the same content.
    const indexed = this.service.store.listMemories({ limit: 10_000 });
    const present = new Set(snapshot.memories.map((memory) => memory.id));
    const missing = indexed.filter((memory) => memory.status !== "forgotten" && !present.has(memory.id));
    for (const memory of missing) {
      const now = this.nowIso();
      const tombstone: MemoryForgetTombstone = {
        id: randomUUID(),
        memoryId: memory.id,
        kind: memory.kind,
        contentHash: memory.contentHash,
        subjectKey: memory.subjectKey,
        sourceKind: memory.sourceKind,
        sourceRef: memory.sourceRef,
        reason: "用户删除记忆文件",
        createdAt: now
      };
      const receipt: MemoryForgetReceipt = {
        id: randomUUID(),
        memoryId: memory.id,
        affectedMemoryIds: [memory.id],
        reason: "用户删除记忆文件",
        redactedVersions: 0,
        redactedEvents: 0,
        targets: [],
        tombstones: [tombstone],
        createdAt: now
      };
      const forgotten: MemoryRecord = {
        ...memory,
        status: "forgotten",
        content: "[已遗忘]",
        subjectKey: "forgotten:" + memory.id,
        scope: "forgotten",
        tags: [],
        source: { type: memory.source.type, id: null, label: "[已遗忘]", excerpt: null },
        allowRecall: false,
        contentHash: memoryContentHash("[已遗忘]"),
        lastVerifiedAt: null,
        expiresAt: null,
        version: memory.version + 1,
        updatedAt: now
      };
      this.files.writeTombstone(tombstone);
      this.files.writeForget(receipt);
      snapshot.tombstones.push(tombstone);
      snapshot.forgets.push(receipt);
      snapshot.memories.push(forgotten);
    }
    // Tombstones outlive deleted entry files. Rebuild a redacted forgotten
    // record for each tombstone so a later reindex does not erase the audit.
    for (const tombstone of snapshot.tombstones) {
      if (snapshot.memories.some((memory) => memory.id === tombstone.memoryId)) continue;
      const previous = indexed.find((memory) => memory.id === tombstone.memoryId);
      const forgotten: MemoryRecord = {
        ...(previous ?? {
          id: tombstone.memoryId,
          kind: tombstone.kind ?? "fact",
          status: "forgotten",
          content: "[已遗忘]",
          subjectKey: tombstone.subjectKey,
          scope: "forgotten",
          tags: [],
          source: { type: "system" as const, id: null, label: "[已遗忘]", excerpt: null },
          confidence: "low" as const,
          sensitivity: "normal" as const,
          tier: "episodic" as const,
          originClass: "verified_system" as const,
          sourceKind: "forgotten",
          sourceRef: tombstone.sourceRef,
          sessionId: null,
          trust: "none" as const,
          taint: "clean" as const,
          importance: 0.1,
          retention: "permanent" as const,
          contentHash: memoryContentHash("[已遗忘]"),
          supersessionKey: null,
          lastVerifiedAt: null,
          expiresAt: null,
          allowRecall: false,
          version: 1,
          supersedesId: null,
          derivedFromId: null,
          validUntil: null,
          createdAt: tombstone.createdAt,
          updatedAt: tombstone.createdAt,
          lastRecalledAt: null,
          recallCount: 0,
          filePath: null,
          feedbackScore: 0,
          feedbackAt: null
        }),
        status: "forgotten",
        content: "[已遗忘]",
        subjectKey: tombstone.subjectKey,
        scope: "forgotten",
        tags: [],
        source: { type: "system" as const, id: null, label: "[已遗忘]", excerpt: null },
        allowRecall: false,
        contentHash: memoryContentHash("[已遗忘]"),
        version: previous?.version ?? 1,
        filePath: null
      };
      snapshot.memories.push(forgotten);
    }
    this.service.store.rebuildMemoryIndex(snapshot);
    return {
      memories: snapshot.memories.length,
      versions: snapshot.versions.length,
      conflicts: snapshot.conflicts.length,
      recalls: snapshot.recalls.length,
      quarantined: snapshot.quarantined.length
    };
  }

  storageInfo(): {
    root: string;
    storage: "files" | "database";
    migration: ReturnType<typeof readMemoryMigration>;
    report: Record<string, unknown> | null;
    counts: { memories: number; files: number };
  } {
    const snapshot = this.files.readSnapshot();
    return {
      root: this.files.root,
      storage: this.storage,
      migration: readMemoryMigration(this.files),
      report: readMigrationReport(this.files),
      counts: {
        memories: this.service.store.listMemories({ limit: 10_000 }).length,
        files: snapshot.memories.length
      }
    };
  }

  settings(): MemorySettings {
    const stored = this.service.store.getMemorySettings();
    const base = stored ? { ...DEFAULT_MEMORY_SETTINGS, ...stored } : this.files.readSettings();
    if (base.autoCapture !== "experience" && base.autoCapture !== "off") {
      return { ...base, autoCapture: "experience", updatedAt: this.nowIso() };
    }
    return base;
  }

  updateSettings(patch: MemorySettingsPatch): MemorySettings {
    const next = this.settings();
    if (patch.autoCapture !== undefined) {
      if (patch.autoCapture !== "experience" && patch.autoCapture !== "off") {
        throw new MemoryError("INVALID_AUTO_CAPTURE", "自动捕获模式不正确");
      }
      next.autoCapture = patch.autoCapture;
    }
    if (patch.maxItems !== undefined) {
      if (!Number.isInteger(patch.maxItems) || patch.maxItems < 1 || patch.maxItems > 50) {
        throw new MemoryError("INVALID_MAX_ITEMS", "召回条数必须在 1 到 50 之间");
      }
      next.maxItems = patch.maxItems;
    }
    if (patch.maxChars !== undefined) {
      if (!Number.isInteger(patch.maxChars) || patch.maxChars < 200 || patch.maxChars > 100_000) {
        throw new MemoryError("INVALID_MAX_CHARS", "召回字符预算必须在 200 到 100000 之间");
      }
      next.maxChars = patch.maxChars;
    }
    if (patch.allowSensitive !== undefined) next.allowSensitive = patch.allowSensitive;
    if (patch.preferenceCapture !== undefined) next.preferenceCapture = patch.preferenceCapture;
    if (patch.alwaysOnMaxItems !== undefined) {
      if (!Number.isInteger(patch.alwaysOnMaxItems) || patch.alwaysOnMaxItems < 1 || patch.alwaysOnMaxItems > 10) {
        throw new MemoryError("INVALID_ALWAYS_ON_ITEMS", "常驻条数必须在 1 到 10 之间");
      }
      next.alwaysOnMaxItems = patch.alwaysOnMaxItems;
    }
    if (patch.alwaysOnMaxChars !== undefined) {
      if (!Number.isInteger(patch.alwaysOnMaxChars) || patch.alwaysOnMaxChars < 200 || patch.alwaysOnMaxChars > 10_000) {
        throw new MemoryError("INVALID_ALWAYS_ON_CHARS", "常驻字符预算必须在 200 到 10000 之间");
      }
      next.alwaysOnMaxChars = patch.alwaysOnMaxChars;
    }
    if (patch.chatMaxItems !== undefined) {
      if (!Number.isInteger(patch.chatMaxItems) || patch.chatMaxItems < 1 || patch.chatMaxItems > 20) {
        throw new MemoryError("INVALID_CHAT_ITEMS", "聊天召回条数必须在 1 到 20 之间");
      }
      next.chatMaxItems = patch.chatMaxItems;
    }
    if (patch.taskMaxItems !== undefined) {
      if (!Number.isInteger(patch.taskMaxItems) || patch.taskMaxItems < 1 || patch.taskMaxItems > 20) {
        throw new MemoryError("INVALID_TASK_ITEMS", "任务召回条数必须在 1 到 20 之间");
      }
      next.taskMaxItems = patch.taskMaxItems;
    }
    if (patch.feedbackEnabled !== undefined) next.feedbackEnabled = patch.feedbackEnabled;
    if (patch.methodAutoLearn !== undefined) next.methodAutoLearn = patch.methodAutoLearn;
    next.updatedAt = this.nowIso();
    this.emit("memory.settings.updated", next);
    return next;
  }

  snapshot(): MemorySnapshot {
    return {
      settings: this.settings(),
      memories: this.service.store.listMemories({ limit: 500 }),
      conflicts: this.service.store.listMemoryConflicts(),
      recalls: this.service.store.listMemoryRecalls().slice(0, 100),
      forgets: this.service.store.listMemoryForgetReceipts().slice(0, 100),
      consolidations: this.service.store.listMemoryConsolidationRuns(20)
    };
  }

  create(input: CreateMemoryInput): MemoryRecord {
    const now = this.nowIso();
    const content = input.content.trim();
    const subjectKey = input.subjectKey.trim().toLowerCase();
    if (!content) throw new MemoryError("EMPTY_CONTENT", "记忆内容不能为空");
    if (!subjectKey) throw new MemoryError("EMPTY_SUBJECT", "记忆主题不能为空");
    const originClass = input.originClass ?? defaultOriginClass(input.source);
    const tier = input.tier ?? (input.kind === "preference" && originClass === "user" ? "curated" : "episodic");
    const retention = input.retention ?? (tier === "instructions" || tier === "curated" ? "permanent" : "30d");
    const contentHash = memoryContentHash(content);
    if (originClass !== "user" && this.service.store.getMemoryForgetTombstone(contentHash)) {
      throw new MemoryError("FORGOTTEN_CONTENT", "该内容已被遗忘，不能由自动流程重新引入", 409);
    }
    const memory: MemoryRecord = {
      id: randomUUID(),
      kind: input.kind,
      status: "candidate",
      content,
      subjectKey,
      scope: input.scope?.trim() || "global",
      tags: uniqueStrings(input.tags ?? []),
      source: input.source,
      confidence: input.confidence ?? "medium",
      sensitivity: input.sensitivity ?? "normal",
      tier,
      originClass,
      sourceKind: input.sourceKind ?? input.source.type,
      sourceRef: input.sourceRef ?? input.source.id ?? input.source.label,
      sessionId: input.sessionId ?? null,
      trust: input.trust ?? defaultTrust(originClass),
      taint: input.taint ?? "clean",
      importance: clamp(input.importance ?? 0.5, 0, 1),
      retention,
      supersessionKey: input.supersessionKey ?? null,
      contentHash,
      lastVerifiedAt: input.lastVerifiedAt ?? (originClass === "user" || originClass === "verified_system" ? now : null),
      expiresAt: input.expiresAt ?? null,
      allowRecall: input.allowRecall ?? (input.sensitivity !== "secret" && tier !== "review"),
      version: 1,
      supersedesId: null,
      derivedFromId: input.derivedFromId ?? null,
      validUntil: input.validUntil ?? null,
      createdAt: now,
      updatedAt: now,
      lastRecalledAt: null,
      recallCount: 0,
      filePath: null,
      feedbackScore: 0,
      feedbackAt: null
    };
    this.assertGovernance(memory);
    this.emit("memory.created", memory);
    this.recordVersion(memory, "创建记忆候选");
    this.linkEntities(memory);
    return memory;
  }

  confirm(id: string): MemoryRecord {
    const memory = this.requireMemory(id);
    if (memory.status === "forgotten") throw new MemoryError("MEMORY_FORGOTTEN", "已遗忘的记忆不能恢复", 409);
    if (memory.status === "active") return memory;
    if (memory.status === "conflict") throw new MemoryError("MEMORY_IN_CONFLICT", "请先解决记忆冲突", 409);
    this.assertGovernance(memory);
    const active = this.service.store.listMemories({ status: "active", limit: 1000 })
      .filter((item) => item.subjectKey === memory.subjectKey && item.id !== memory.id);
    const different = active.filter((item) => normalize(item.content) !== normalize(memory.content));
    if (different.length > 0) {
      return this.markConflict(memory, different);
    }
    const nextTier = memory.tier === "review"
      ? (memory.kind === "preference" ? "curated" as const : "episodic" as const)
      : memory.tier;
    const next: MemoryRecord = {
      ...memory,
      status: "active",
      tier: nextTier,
      allowRecall: memory.tier === "review" ? memory.sensitivity !== "secret" : memory.allowRecall,
      importance: memory.tier === "review" && nextTier === "curated" ? 0.85 : memory.importance,
      retention: memory.tier === "review" && nextTier === "curated" ? "permanent" : memory.retention,
      updatedAt: this.nowIso()
    };
    this.assertGovernance(next);
    this.emit("memory.updated", next);
    return next;
  }

  correct(id: string, input: CorrectMemoryInput): MemoryRecord {
    const memory = this.requireMemory(id);
    if (memory.status === "forgotten") throw new MemoryError("MEMORY_FORGOTTEN", "已遗忘的记忆不能修改", 409);
    const next: MemoryRecord = {
      ...memory,
      content: input.content?.trim() || memory.content,
      scope: input.scope?.trim() || memory.scope,
      tags: input.tags ? uniqueStrings(input.tags) : memory.tags,
      confidence: input.confidence ?? memory.confidence,
      sensitivity: input.sensitivity ?? memory.sensitivity,
      allowRecall: input.allowRecall ?? memory.allowRecall,
      validUntil: input.validUntil === undefined ? memory.validUntil : input.validUntil,
      contentHash: memoryContentHash(input.content?.trim() || memory.content),
      lastVerifiedAt: this.nowIso(),
      version: memory.version + 1,
      updatedAt: this.nowIso()
    };
    if (!next.content) throw new MemoryError("EMPTY_CONTENT", "记忆内容不能为空");
    this.assertGovernance(next);
    this.emit("memory.updated", next);
    this.recordVersion(next, input.reason.trim() || "用户纠正记忆");
    if (next.status === "active") this.detectConflict(next);
    return next;
  }

  markSensitive(id: string, sensitivity: MemorySensitivity, allowRecall?: boolean): MemoryRecord {
    const memory = this.requireMemory(id);
    const next: MemoryRecord = {
      ...memory,
      sensitivity,
      allowRecall: sensitivity === "secret" ? false : allowRecall ?? memory.allowRecall,
      version: memory.version + 1,
      updatedAt: this.nowIso()
    };
    this.emit("memory.updated", next);
    this.recordVersion(next, "调整敏感度");
    return next;
  }

  /**
   * A model or background extractor may only propose. It never activates a
   * memory; the user has to confirm it in the UI or via an explicit user
   * message that is then handled as a user edit.
   */
  propose(input: {
    kind: MemoryKind;
    content: string;
    subjectKey: string;
    scope?: string;
    evidence: string;
    sensitivity?: MemorySensitivity;
    tags?: string[];
  }): MemoryRecord {
    const content = input.content.trim();
    if (!content) throw new MemoryError("EMPTY_CONTENT", "记忆内容不能为空");
    if (input.kind === "preference" && this.settings().preferenceCapture === "off") {
      throw new MemoryError("PREFERENCE_CAPTURE_OFF", "偏好候选捕获已关闭", 409);
    }
    if (input.sensitivity === "secret") throw new MemoryError("SECRET_NOT_STORED", "secret 内容不允许进入记忆候选", 403);
    const existing = this.service.store.listMemories({ kind: input.kind, limit: 1000 })
      .find((memory) => memory.subjectKey === input.subjectKey && memory.content.trim() === content
        && (memory.status === "candidate" || memory.status === "active"));
    if (existing) return existing;
    return this.create({
      kind: input.kind,
      content,
      subjectKey: input.subjectKey,
      scope: input.scope ?? "global",
      tags: input.tags ?? [],
      source: {
        type: "user",
        id: null,
        label: "对话提案（待确认）",
        excerpt: input.evidence.slice(0, 400)
      },
      confidence: "medium",
      sensitivity: input.sensitivity ?? "normal",
      allowRecall: false,
      tier: "review",
      originClass: "agent",
      sourceKind: "chat_proposal",
      sourceRef: "propose_memory",
      trust: "medium",
      importance: 0.5,
      retention: "permanent"
    });
  }
  feedback(id: string, useful: boolean, note = ""): MemoryRecord {
    const memory = this.requireMemory(id);
    const settings = this.settings();
    if (settings.feedbackEnabled === false) {
      throw new MemoryError("FEEDBACK_DISABLED", "记忆反馈已关闭");
    }
    const delta = useful ? 1 : -1;
    const score = clamp((memory.feedbackScore ?? 0) + delta, -2, 2);
    const next: MemoryRecord = {
      ...memory,
      feedbackScore: score,
      feedbackAt: this.nowIso(),
      importance: clamp(memory.importance + (useful ? 0.08 : -0.12), 0, 1),
      allowRecall: score <= -2 ? false : memory.allowRecall,
      updatedAt: this.nowIso(),
      version: memory.version + 1
    };
    this.emit("memory.updated", next);
    this.recordVersion(next, (useful ? "用户标记有用" : "用户标记没用") + (note.trim() ? "：" + note.trim() : ""));
    return next;
  }

  /** Turn a candidate into a permanently injected rule or preference. */
  setTier(id: string, tier: MemoryTier, options: { importance?: number; retention?: MemoryRetention; allowRecall?: boolean } = {}): MemoryRecord {
    const memory = this.requireMemory(id);
    if (memory.status === "forgotten") throw new MemoryError("MEMORY_FORGOTTEN", "已遗忘的记忆不能修改", 409);
    const next: MemoryRecord = {
      ...memory,
      status: memory.status === "conflict" ? "conflict" : "active",
      tier,
      importance: clamp(options.importance ?? (tier === "instructions" ? 0.95 : tier === "curated" ? 0.85 : memory.importance), 0, 1),
      retention: options.retention ?? (tier === "instructions" || tier === "curated" ? "permanent" : memory.retention),
      allowRecall: options.allowRecall ?? (tier === "review" ? false : true),
      version: memory.version + 1,
      updatedAt: this.nowIso()
    };
    this.assertGovernance(next);
    this.emit("memory.updated", next);
    this.recordVersion(next, tier === "instructions" ? "设为常驻规则" : tier === "curated" ? "设为常驻偏好" : "调整记忆层级");
    return next;
  }

  /**
   * Explicitly replace an active memory (e.g. "change my preference to ...").
   * The old record is superseded, not turned into a conflict.
   */
  supersede(id: string, input: { content: string; reason: string; scope?: string; tags?: string[] }): MemoryRecord {
    const old = this.requireMemory(id);
    if (old.status === "forgotten") throw new MemoryError("MEMORY_FORGOTTEN", "已遗忘的记忆不能替换", 409);
    const now = this.nowIso();
    this.emit("memory.updated", { ...old, status: "superseded", allowRecall: false, version: old.version + 1, updatedAt: now });
    const next = this.create({
      kind: old.kind,
      content: input.content,
      subjectKey: old.subjectKey,
      scope: input.scope ?? old.scope,
      tags: input.tags ?? old.tags,
      source: { type: "user", id: null, label: "用户更新", excerpt: input.reason },
      confidence: "high",
      sensitivity: old.sensitivity,
      allowRecall: old.sensitivity !== "secret",
      tier: old.tier,
      originClass: "user",
      sourceKind: "user_edit",
      sourceRef: old.id,
      trust: "high",
      importance: old.importance,
      retention: old.retention,
      supersessionKey: old.supersessionKey,
      derivedFromId: old.id
    });
    const active = this.confirm(next.id);
    return active;
  }

  forget(id: string, reason = "用户要求遗忘"): MemoryRecord {
    const memory = this.requireMemory(id);
    if (memory.status === "forgotten") return memory;
    const preview = this.previewForget(id);
    this.forgetMemories(preview.affected.map((item) => item.memoryId), reason);
    return this.requireMemory(id);
  }

  previewForget(id: string): MemoryForgetPreview {
    return this.previewForgetMemories([this.requireMemory(id)]);
  }

  previewForgetSource(sourceId: string): MemoryForgetPreview {
    const roots = this.service.store.listMemories({ limit: 10_000 })
      .filter((memory) => memory.source.id === sourceId);
    if (roots.length === 0) throw new MemoryError("MEMORY_SOURCE_NOT_FOUND", "没有找到该来源对应的记忆", 404);
    return this.previewForgetMemories(roots);
  }

  forgetSource(input: ForgetSourceInput): MemoryForgetPreview | { receipt: MemoryForgetReceipt; affectedMemoryIds: string[] } {
    const preview = this.previewForgetSource(input.sourceId);
    if (input.dryRun) return preview;
    const receipt = this.forgetMemories(
      preview.affected.map((item) => item.memoryId),
      input.reason?.trim() || "用户要求遗忘来源 " + input.sourceId
    );
    return { receipt, affectedMemoryIds: receipt.affectedMemoryIds };
  }

  resolveConflict(id: string, resolution: "keep_left" | "keep_right" | "merged", note = "", content?: string): MemoryConflict {
    const conflict = this.service.store.getMemoryConflict(id);
    if (!conflict) throw new MemoryError("CONFLICT_NOT_FOUND", "记忆冲突不存在", 404);
    if (conflict.status === "resolved") throw new MemoryError("CONFLICT_RESOLVED", "记忆冲突已经解决", 409);
    const [leftId, rightId] = conflict.memoryIds;
    const left = leftId ? this.requireMemory(leftId) : null;
    const right = rightId ? this.requireMemory(rightId) : null;
    if (!left || !right) throw new MemoryError("CONFLICT_INCOMPLETE", "冲突中的记忆不完整", 409);

    if (resolution === "merged") {
      const merged = content?.trim();
      if (!merged) throw new MemoryError("MERGE_CONTENT_REQUIRED", "合并冲突时需要提供合并后的内容");
      const next: MemoryRecord = {
        ...left,
        content: merged,
        contentHash: memoryContentHash(merged),
        lastVerifiedAt: this.nowIso(),
        status: "active",
        version: left.version + 1,
        updatedAt: this.nowIso()
      };
      this.emit("memory.updated", next);
      this.recordVersion(next, note || "用户合并冲突");
      this.emit("memory.updated", { ...right, status: "superseded", allowRecall: false, updatedAt: this.nowIso() });
    } else {
      const winner = resolution === "keep_left" ? left : right;
      const loser = resolution === "keep_left" ? right : left;
      this.emit("memory.updated", { ...winner, status: "active", updatedAt: this.nowIso() });
      this.emit("memory.updated", { ...loser, status: "superseded", allowRecall: false, updatedAt: this.nowIso() });
    }

    const resolved: MemoryConflict = {
      ...conflict,
      status: "resolved",
      resolution,
      note: note.trim(),
      resolvedAt: this.nowIso()
    };
    this.emit("memory.conflict.updated", resolved);
    return resolved;
  }

  recall(input: RecallInput): RecallResult {
    const task = this.service.store.getTask(input.taskId);
    if (!task) throw new MemoryError("TASK_NOT_FOUND", "任务不存在", 404);
    const settings = this.settings();
    return this.recallQuery({
      auditTaskId: task.id,
      queryText: [task.title, task.goal, input.text ?? ""].join("\n"),
      runId: input.runId ?? null,
      scope: input.scope ?? task.taskKind ?? "task",
      scopes: input.scopes ?? [],
      maxItems: input.maxItems ?? Math.min(settings.taskMaxItems ?? settings.maxItems, settings.maxItems),
      maxChars: input.maxChars ?? settings.maxChars,
      recordAudit: true
    });
  }

  recallForConversation(input: RecallConversationInput): RecallResult {
    const conversation = this.service.store.getConversation(input.conversationId);
    if (!conversation) throw new MemoryError("CONVERSATION_NOT_FOUND", "对话不存在", 404);
    const settings = this.settings();
    return this.recallQuery({
      auditTaskId: `chat:${conversation.id}`,
      queryText: [conversation.title, input.text ?? ""].join("\n"),
      runId: null,
      scope: input.scope ?? "chat",
      scopes: input.scopes ?? [],
      maxItems: input.maxItems ?? Math.min(settings.chatMaxItems ?? settings.maxItems, settings.maxItems),
      maxChars: input.maxChars ?? settings.maxChars,
      recordAudit: true
    });
  }

  /**
   * Semantic recall uses the same local bge model as the library. It stays
   * async and falls back to the synchronous lexical lane when the model is
   * still downloading, so chat and task starts never block on model I/O.
   */
  async recallSemantic(input: RecallInput): Promise<RecallResult> {
    const task = this.service.store.getTask(input.taskId);
    if (!task) throw new MemoryError("TASK_NOT_FOUND", "任务不存在", 404);
    const settings = this.settings();
    const queryText = [task.title, task.goal, input.text ?? ""].join("\n");
    const semantic = await this.embeddings.semanticContext(queryText);
    return this.recallQuery({
      auditTaskId: task.id,
      queryText,
      runId: input.runId ?? null,
      scope: input.scope ?? task.taskKind ?? "task",
      scopes: input.scopes ?? [],
      maxItems: input.maxItems ?? Math.min(settings.taskMaxItems ?? settings.maxItems, settings.maxItems),
      maxChars: input.maxChars ?? settings.maxChars,
      recordAudit: true
    }, semantic ?? undefined);
  }

  async recallForConversationSemantic(input: RecallConversationInput): Promise<RecallResult> {
    const conversation = this.service.store.getConversation(input.conversationId);
    if (!conversation) throw new MemoryError("CONVERSATION_NOT_FOUND", "对话不存在", 404);
    const settings = this.settings();
    const queryText = [conversation.title, input.text ?? ""].join("\n");
    const semantic = await this.embeddings.semanticContext(queryText);
    return this.recallQuery({
      auditTaskId: `chat:${conversation.id}`,
      queryText,
      runId: null,
      scope: input.scope ?? "chat",
      scopes: input.scopes ?? [],
      maxItems: input.maxItems ?? Math.min(settings.chatMaxItems ?? settings.maxItems, settings.maxItems),
      maxChars: input.maxChars ?? settings.maxChars,
      recordAudit: true
    }, semantic ?? undefined);
  }

  /** Side-effect-free preview of what would be injected for a query. */  preview(input: { text: string; scope?: string; scopes?: string[]; maxItems?: number; maxChars?: number }): RecallResult {
    const settings = this.settings();
    const scope = input.scope ?? "chat";
    return this.recallQuery({
      auditTaskId: "preview",
      queryText: input.text,
      runId: null,
      scope,
      scopes: input.scopes ?? [],
      maxItems: input.maxItems ?? Math.min(scope === "chat" ? settings.chatMaxItems ?? settings.maxItems : settings.taskMaxItems ?? settings.maxItems, settings.maxItems),
      maxChars: input.maxChars ?? settings.maxChars,
      recordAudit: false
    });
  }

  private linkEntities(memory: MemoryRecord): void {
    const keys = [memory.subjectKey, ...memory.tags].map((value) => value.trim()).filter(Boolean).slice(0, 8);
    for (const key of keys) {
      for (const entity of this.service.store.findEntitiesByName(key).slice(0, 5)) {
        try {
          const event = this.service.store.appendEvent({
            type: "memory.entity.linked",
            taskId: null,
            payload: { memoryId: memory.id, entityId: entity.id, relation: "subject" }
          });
          this.service.bus.publish(event);
        } catch {
          // Entity linking is best effort and never blocks memory creation.
        }
      }
    }
  }

  private recallQuery(input: {
    auditTaskId: string;
    queryText: string;
    runId: string | null;
    scope: string;
    scopes: string[];
    maxItems?: number | undefined;
    maxChars?: number | undefined;
    recordAudit: boolean;
  }, semantic?: SemanticRecallContext): RecallResult {
    const settings = this.settings();
    const maxItems = clamp(input.maxItems ?? settings.maxItems, 1, 50);
    const maxChars = clamp(input.maxChars ?? settings.maxChars, 200, 100_000);
    const queryText = input.queryText;
    const scopes = [...new Set([input.scope, ...input.scopes].map((scope) => scope.trim()).filter(Boolean))];
    const terms = termsOf(queryText);
    const now = this.clock().getTime();
    const candidates = this.service.store.listMemories({ status: "active", limit: 1000 })
      .filter((memory) => memory.allowRecall)
      .filter((memory) => isEvaluationMemory(queryText) || !isEvaluationMemory(memory.content))
      .filter((memory) => !memory.validUntil || Date.parse(memory.validUntil) > now)
      .filter((memory) => !memory.expiresAt || Date.parse(memory.expiresAt) > now)
      .filter((memory) => memory.taint === "clean")
      .filter((memory) => memory.originClass !== "untrusted")
      .filter((memory) => memory.tier !== "review")
      .filter((memory) => !isEphemeralMemory(memory, now))
      .filter((memory) => recallSensitivityAllowed(memory, settings));
    const termWeights = termWeightsFor(terms, candidates);

    const queryEntities = this.service.store.listEntities({ status: "active", limit: 5000 })
      .filter((entity) => entity.canonicalName.trim().length >= 2 && normalize(queryText).includes(normalize(entity.canonicalName)))
      .map((entity) => entity.id);
    const entityIdSet = new Set(queryEntities);
    const linksByMemory = new Map<string, string[]>();
    for (const link of this.service.store.listMemoryEntityLinks()) {
      const list = linksByMemory.get(link.memoryId) ?? [];
      list.push(link.entityId);
      linksByMemory.set(link.memoryId, list);
    }

    const alwaysOnBudgetItems = Math.min(settings.alwaysOnMaxItems ?? 3, maxItems);
    const alwaysOnBudgetChars = Math.min(settings.alwaysOnMaxChars ?? 1200, Math.floor(maxChars * 0.4));
    const alwaysOn = candidates
      .filter((memory) => memory.tier === "instructions" || memory.tier === "curated")
      .filter((memory) => memory.trust === "high" || memory.trust === "medium")
      .filter((memory) => memory.scope === "global" || memoryScopeAllowed(memory, scopes))
      .sort((left, right) => tierRank(left.tier) - tierRank(right.tier)
        || right.importance - left.importance
        || right.updatedAt.localeCompare(left.updatedAt));
    const picked: { memory: MemoryRecord; score: number; reason: string; lane: MemoryRecall["lane"] }[] = [];
    const pickedIds = new Set<string>();
    let usedChars = 0;
    for (const memory of alwaysOn) {
      if (picked.length >= alwaysOnBudgetItems) break;
      const nextChars = usedChars + memory.content.length;
      if (nextChars > alwaysOnBudgetChars) continue;
      picked.push({
        memory,
        score: 100 + memory.importance,
        reason: "常驻注入：" + alwaysOnReason(memory),
        lane: "always_on"
      });
      pickedIds.add(memory.id);
      usedChars = nextChars;
    }

    const scored = candidates
      .filter((memory) => !pickedIds.has(memory.id))
      .filter((memory) => memory.tier === "episodic" || memory.tier === "prospective")
      .map((memory) => scoreMemory(memory, queryText, termWeights, {
        scopes,
        now,
        entityIds: entityIdSet,
        memoryEntityIds: linksByMemory.get(memory.id) ?? []
      }))
      .filter((item) => item.score > 0)
      .sort((left, right) => right.score - left.score || right.memory.updatedAt.localeCompare(left.memory.updatedAt));

    // Fuzzy lane + RRF fusion. This lane is character n-gram similarity; it
    // catches near-verbatim rewrites but is not a semantic embedding. When the
    // local bge model is ready, semantic replaces it with real cosine distance.
    const localQueryVector = localTextVector(queryText);
    const queryVector = semantic?.queryVector ?? localQueryVector;
    const denseLane = candidates
      .filter((memory) => !pickedIds.has(memory.id))
      .filter((memory) => memory.tier === "episodic" || memory.tier === "prospective")
      .filter((memory) => memory.scope === "global" || memoryScopeAllowed(memory, scopes))
      .map((memory) => {
        const semanticVector = semantic?.vectors.get(memory.id);
        const similarity = semanticVector && semantic
          ? cosineSimilarity(semantic.queryVector, semanticVector)
          : vectorCosine(localQueryVector, localTextVector(memory.content));
        return { memory, similarity, semantic: Boolean(semanticVector && semantic) };
      })
      .filter((item) => item.similarity >= (item.semantic ? 0.42 : 0.32))
      .sort((left, right) => right.similarity - left.similarity)
      .slice(0, Math.max(20, maxItems * 4));
    const fused = reciprocalRankFusion([
      { lane: "lexical", ids: scored.map((item) => item.memory.id) },
      { lane: "dense", ids: denseLane.map((item) => item.memory.id) }
    ]);
    const hybrid = [...new Set([...scored.map((item) => item.memory.id), ...denseLane.map((item) => item.memory.id)])]
      .map((id) => {
        const lexical = scored.find((item) => item.memory.id === id);
        const dense = denseLane.find((item) => item.memory.id === id);
        const memory = lexical?.memory ?? dense!.memory;
        const base = lexical?.score ?? 0;
        const rrf = fused.get(id)?.score ?? 0;
        const score = (base + rrf * 60) * memoryDecayFactor(memory, now);
        const reason = lexical?.reason
          ?? appendProvenance(
            `${dense!.semantic ? `语义邻近：${semantic?.modelId ?? "embedding"}` : "字面邻近：local n-gram"} 相似度 ${dense!.similarity.toFixed(2)}`,
            memory
          );
        return { memory, score, reason };
      })
      .sort((left, right) => right.score - left.score || right.memory.updatedAt.localeCompare(left.memory.updatedAt));

    const dedupedHybrid = dedupeRecallItems(hybrid);
    for (const item of dedupedHybrid) {
      if (picked.length >= maxItems) break;
      const nextChars = usedChars + item.memory.content.length;
      if (nextChars > maxChars) continue;
      picked.push({ ...item, lane: "on_demand" });
      usedChars = nextChars;
    }

    const recalls: MemoryRecall[] = [];
    const memories: MemoryRecord[] = [];
    for (const item of picked) {
      const recall: MemoryRecall = {
        id: randomUUID(),
        memoryId: item.memory.id,
        taskId: input.auditTaskId,
        runId: input.runId,
        lane: item.lane,
        reason: item.reason,
        score: item.score,
        createdAt: this.nowIso()
      };
      if (input.recordAudit) {
        this.emit("memory.recalled", recall);
        const updated = {
          ...item.memory,
          lastRecalledAt: recall.createdAt,
          recallCount: item.memory.recallCount + 1
        };
        this.emit("memory.updated", updated);
        recalls.push(recall);
        memories.push(updated);
      } else {
        recalls.push(recall);
        memories.push(item.memory);
      }
    }

    return {
      memories,
      recalls,
      contextPack: buildContextPack(picked.map((item) => ({ memory: item.memory, lane: item.lane }))),
      usedChars,
      budget: { maxItems, maxChars }
    };
  }

  captureExperience(taskId: string): MemoryRecord | null {
    const settings = this.settings();
    if (settings.autoCapture !== "experience") return null;
    const task = this.service.store.getTask(taskId);
    if (!task || !["completed", "failed", "recoverable"].includes(task.status)) return null;
    const existing = this.service.store.listMemories({ kind: "experience", limit: 1000 })
      .find((memory) => memory.derivedFromId === taskId);
    if (existing) return existing.status === "active" ? existing : this.confirm(existing.id);
    const runs = this.service.store.listRuns(taskId);
    const retries = Math.max(0, runs.length - 1);
    const summary = (task.resultSummary ?? "").trim();
    // A single successful, tool-free answer is not a lesson. It is noise that
    // makes later recall worse, so it is intentionally not captured.
    const trivial = task.status === "completed"
      && retries === 0
      && !task.error
      && summary.length < 20;
    if (trivial) return null;
    const lesson = structuredLesson(task, retries, runs.map((run) => run.id));
    const captured = this.create({
      kind: "experience",
      content: lesson,
      subjectKey: "experience:" + task.id,
      scope: task.projectId
        ? projectMemoryScope(task.projectId)
        : task.taskKind ?? "task",
      tags: [
        "experience",
        task.status,
        task.taskKind ?? "custom",
        task.executorId ? "executor:" + task.executorId : "executor:unknown",
        retries > 0 ? "retry" : "first_try",
        ...(task.error ? ["tool_error"] : [])
      ],
      source: {
        type: "task",
        id: task.id,
        label: task.title,
        excerpt: (task.error?.message ?? task.nextAction ?? summary).slice(0, 400) || null
      },
      confidence: task.status === "completed" ? "medium" : "low",
      sensitivity: "normal",
      allowRecall: true,
      tier: "episodic",
      originClass: "verified_system",
      trust: "medium",
      importance: task.status === "completed" ? 0.55 : 0.7,
      retention: "30d",
      derivedFromId: taskId
    });
    const active = this.confirm(captured.id);
    if (settings.methodAutoLearn) this.learnMethodFromExperience(active);
    return active;
  }

  /** Cluster two similar, non-trivial experiences into a review-only method candidate. */
  learnMethodFromExperience(experience: MemoryRecord): MemoryRecord | null {
    if (experience.kind !== "experience" || experience.status !== "active") return null;
    const taskKind = experience.tags[2] ?? "custom";
    const similar = this.service.store.listMemories({ kind: "experience", limit: 1000 })
      .filter((memory) => memory.status === "active" && memory.id !== experience.id)
      .filter((memory) => memory.tags.includes(taskKind) && memory.content.length >= 160);
    if (similar.length < 1) return null;
    const key = "method:" + taskKind + ":" + experience.subjectKey.split(":").slice(1, 3).join(":");
    const existing = this.service.store.listMemories({ kind: "method", limit: 1000 })
      .find((memory) => memory.subjectKey === key && memory.status !== "forgotten");
    if (existing) return existing;
    const verification = experience.content.split("验证：")[1]?.split("\n")[0] || "完成后用真实结果核对。";
    const method = this.create({
      kind: "method",
      content: [
        "适用场景：" + taskKind + " 类任务",
        "步骤：先复用已验证的执行顺序，再处理新增变量。",
        "坑：" + (experience.tags.includes("retry") ? "首次尝试有失败或返工，先检查环境与输入。" : "避免重复探索已经验证的步骤。"),
        "验证：" + verification,
        "证据：" + [experience.id, ...similar.slice(0, 2).map((memory) => memory.id)].join(", ")
      ].join("\n"),
      subjectKey: key,
      scope: experience.scope,
      tags: ["method", "candidate", taskKind],
      source: { type: "method", id: experience.id, label: "经验聚类", excerpt: experience.content.slice(0, 300) },
      confidence: "low",
      sensitivity: "normal",
      allowRecall: false,
      tier: "review",
      originClass: "verified_system",
      trust: "medium",
      importance: 0.5,
      retention: "permanent"
    });
    return method;
  }

  /** Review-only list of method candidates and adopted methods. */
  listMethods(): MemoryRecord[] {
    return this.service.store.listMemories({ kind: "method", limit: 1000 });
  }

  decideMethod(id: string, decision: "trial" | "adopt" | "revert"): MemoryRecord {
    const method = this.requireMemory(id);
    if (method.kind !== "method") throw new MemoryError("NOT_A_METHOD", "这条记录不是方法", 409);
    const now = this.nowIso();
    const tier: MemoryTier = decision === "trial" ? "prospective" : decision === "adopt" ? "curated" : "review";
    const status = decision === "revert" ? "superseded" : "active";
    const next: MemoryRecord = {
      ...method,
      status,
      tier,
      allowRecall: decision === "trial" || decision === "adopt",
      importance: decision === "adopt" ? 0.8 : method.importance,
      retention: decision === "adopt" ? "permanent" : method.retention,
      updatedAt: now,
      version: method.version + 1
    };
    this.assertGovernance(next);
    this.emit("memory.updated", next);
    this.recordVersion(next, decision === "trial" ? "方法进入试用" : decision === "adopt" ? "用户采纳方法" : "用户回滚方法");
    this.files.appendMethodTrial({
      memoryId: next.id,
      decision,
      fromTier: method.tier,
      toTier: next.tier,
      at: now
    });
    return next;
  }

  exportData() {
    const memories = this.service.store.listMemories({ limit: 10_000 });
    return {
      schemaVersion: 1,
      exportedAt: this.nowIso(),
      settings: this.settings(),
      memories,
      versions: memories.flatMap((memory) => this.service.store.listMemoryVersions(memory.id)),
      conflicts: this.service.store.listMemoryConflicts(),
      recalls: this.service.store.listMemoryRecalls(),
      forgets: this.service.store.listMemoryForgetReceipts(),
      tombstones: this.service.store.listMemoryForgetTombstones(),
      consolidations: this.service.store.listMemoryConsolidationRuns(500)
    };
  }

  explain(id: string) {
    const memory = this.requireMemory(id);
    const versions = this.service.store.listMemoryVersions(id);
    const recalls = this.service.store.listMemoryRecalls(id);
    const conflicts = this.service.store.listMemoryConflicts().filter((conflict) => conflict.memoryIds.includes(id));
    const eligibility = explainEligibility(memory, this.settings());
    return {
      memory,
      whyRemembered: [
        "来源：" + memory.source.label,
        "来源类型：" + memory.originClass,
        "信任：" + memory.trust,
        "污染状态：" + memory.taint,
        "层级：" + memory.tier,
        "置信度：" + memory.confidence,
        "重要性：" + memory.importance,
        "留存：" + memory.retention,
        "内容哈希：" + memory.contentHash
      ],
      eligibility,
      versions,
      recalls,
      conflicts
    };
  }

  consolidate(input: ConsolidationInput = {}): MemoryConsolidationRun {
    const startedAt = this.nowIso();
    const runId = randomUUID();
    const plan = planMemoryConsolidation(this.service.store.listMemories({ limit: 10_000 }), {
      scope: input.scope,
      minClusterSize: input.minClusterSize,
      maxGroups: input.maxGroups,
      now: this.clock()
    });
    const skipped = [...plan.skipped];
    const applicableGroups: MemoryConsolidationGroup[] = [];
    for (const group of plan.groups) {
      if (group.conflicts.length > 0) {
        skipped.push({ memoryId: group.sourceMemoryIds[0] ?? group.id, reason: "内容冲突，未自动覆盖；请人工确认" });
        continue;
      }
      applicableGroups.push(group);
    }
    const applicableIds = new Set(applicableGroups.flatMap((group) => group.sourceMemoryIds));
    const sources = plan.sources.filter((source) => !input.apply || applicableIds.has(source.memoryId));
    const now = this.nowIso();
    const buildRun = (
      status: MemoryConsolidationRun["status"],
      appliedMemoryIds: string[],
      error: string | null,
      completedAt: string | null
    ): MemoryConsolidationRun => {
      const run: MemoryConsolidationRun = {
        id: runId,
        status,
        dryRun: !input.apply,
        scope: input.scope?.trim() || null,
        startedAt,
        completedAt,
        groups: plan.groups,
        sources,
        appliedMemoryIds,
        skipped,
        error,
        report: ""
      };
      run.report = consolidationReport(run);
      return run;
    };

    if (!input.apply || applicableGroups.length === 0) {
      const run = buildRun("planned", [], null, this.nowIso());
      this.emit("memory.consolidation.updated", run);
      return run;
    }

    const stale = sources.find((source) => {
      const current = this.service.store.getMemory(source.memoryId);
      return !current || current.status !== "active" || current.contentHash !== source.contentHash || current.version !== source.version;
    });
    if (stale) {
      const run = buildRun("failed", [], "来源记忆已变化，请重新生成巩固计划：" + stale.memoryId, this.nowIso());
      this.emit("memory.consolidation.updated", run);
      return run;
    }

    const events: Array<{ type: string; payload: unknown }> = [];
    const appliedMemoryIds: string[] = [];
    try {
      for (const group of applicableGroups) {
        const candidate = this.buildConsolidatedMemory(group, runId, now);
        this.assertGovernance(candidate);
        events.push({ type: "memory.created", payload: candidate });
        events.push({ type: "memory.version.recorded", payload: this.versionPayload(candidate, "记忆巩固生成", now) });
        appliedMemoryIds.push(candidate.id);
        for (const sourceId of group.sourceMemoryIds) {
          const source = this.requireMemory(sourceId);
          const snapshot = sources.find((item) => item.memoryId === sourceId);
          if (!snapshot || source.status !== "active" || source.contentHash !== snapshot.contentHash || source.version !== snapshot.version) {
            throw new MemoryError("CONSOLIDATION_STALE", "巩固期间来源记忆发生变化", 409);
          }
          events.push({
            type: "memory.updated",
            payload: { ...source, status: "superseded", allowRecall: false, version: source.version + 1, updatedAt: now }
          });
        }
      }
      const run = buildRun("applied", appliedMemoryIds, null, this.nowIso());
      events.push({ type: "memory.consolidation.updated", payload: run });
      const envelopes = this.service.store.appendEvents(events);
      for (const envelope of envelopes) this.service.bus.publish(envelope);
      return run;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const run = buildRun("failed", [], message, this.nowIso());
      this.emit("memory.consolidation.updated", run);
      return run;
    }
  }

  private previewForgetMemories(roots: MemoryRecord[]): MemoryForgetPreview {
    const all = this.service.store.listMemories({ limit: 10_000 });
    const affected = new Map<string, MemoryForgetPreview["affected"][number]>();
    const queue: Array<{ memory: MemoryRecord; path: string[] }> = [];
    for (const root of roots) {
      if (affected.has(root.id)) continue;
      affected.set(root.id, {
        memoryId: root.id,
        relationship: "direct",
        derivationPath: [root.id],
        subjectKey: root.subjectKey,
        sourceLabel: root.source.label,
        contentHash: root.contentHash
      });
      queue.push({ memory: root, path: [root.id] });
    }
    while (queue.length > 0) {
      const current = queue.shift()!;
      const derived = all.filter((memory) => memory.id !== current.memory.id
        && (memory.derivedFromId === current.memory.id || memory.tags.includes("source:" + current.memory.id)));
      for (const memory of derived) {
        if (affected.has(memory.id)) continue;
        const path = [...current.path, memory.id];
        affected.set(memory.id, {
          memoryId: memory.id,
          relationship: "derived",
          derivationPath: path,
          subjectKey: memory.subjectKey,
          sourceLabel: memory.source.label,
          contentHash: memory.contentHash
        });
        queue.push({ memory, path });
      }
    }
    return { rootMemoryIds: roots.map((memory) => memory.id), affected: [...affected.values()] };
  }

  private forgetMemories(ids: string[], reason: string): MemoryForgetReceipt {
    const now = this.nowIso();
    const memories = [...new Set(ids)]
      .map((id) => this.service.store.getMemory(id))
      .filter((memory): memory is MemoryRecord => Boolean(memory && memory.status !== "forgotten"));
    if (memories.length === 0) throw new MemoryError("MEMORY_ALREADY_FORGOTTEN", "没有需要遗忘的记忆", 409);
    const tombstones: MemoryForgetTombstone[] = [];
    let redactedVersions = 0;
    let redactedEvents = 0;
    for (const memory of memories) {
      const subjectKey = "forgotten:" + memory.id;
      const contentHash = memory.contentHash;
      const next: MemoryRecord = {
        ...memory,
        status: "forgotten",
        content: "[已遗忘]",
        subjectKey,
        scope: "forgotten",
        tags: [],
        source: { type: memory.source.type, id: null, label: "[已遗忘]", excerpt: null },
        allowRecall: false,
        validUntil: null,
        contentHash: memoryContentHash("[已遗忘]"),
        lastVerifiedAt: null,
        expiresAt: null,
        version: memory.version + 1,
        updatedAt: now
      };
      this.emit("memory.updated", next);
      this.recordVersion(next, reason);
      for (const conflict of this.service.store.listMemoryConflicts("pending")) {
        if (!conflict.memoryIds.includes(memory.id)) continue;
        this.emit("memory.conflict.updated", {
          ...conflict,
          status: "resolved",
          note: [conflict.note, "因记忆遗忘自动关闭"].filter(Boolean).join("；"),
          resolvedAt: now
        } satisfies MemoryConflict);
      }
      const scrubbed = this.service.store.scrubForgottenMemory(memory.id, { content: next.content, subjectKey, scope: next.scope });
      redactedVersions += scrubbed.redactedVersions;
      redactedEvents += scrubbed.redactedEvents;
      tombstones.push({
        id: randomUUID(),
        memoryId: memory.id,
        kind: memory.kind,
        contentHash,
        subjectKey: "forgotten:" + memory.id,
        sourceKind: memory.sourceKind,
        sourceRef: memory.sourceRef,
        reason,
        createdAt: now
      });
    }
    const redactedRuns = this.service.store.scrubConsolidationRuns(
      tombstones.map((tombstone) => ({ memoryId: tombstone.memoryId, content: memories.find((memory) => memory.id === tombstone.memoryId)?.content ?? "" }))
    );
    const receipt: MemoryForgetReceipt = {
      id: randomUUID(),
      memoryId: memories[0]!.id,
      affectedMemoryIds: memories.map((memory) => memory.id),
      reason,
      redactedVersions,
      redactedEvents,
      targets: [
        { target: "projection", status: "complete", detail: memories.length + " 条记录已替换为墓碑" },
        { target: "versions", status: "complete", detail: "历史版本正文与来源摘要已脱敏" },
        { target: "event-log", status: "complete", detail: "相关记忆事件正文已脱敏" },
        { target: "recall-audit", status: "complete", detail: "召回原因已移除匹配词" },
        { target: "devices", status: "complete", detail: "本地没有持久化记忆副本" },
        { target: "derivations", status: "complete", detail: "派生记忆已按来源链传播遗忘" },
        { target: "consolidation", status: "complete", detail: redactedRuns + " 个巩固报告已脱敏" }
      ],
      tombstones,
      createdAt: now
    };
    this.emit("memory.forgotten", receipt);
    return receipt;
  }

  private detectConflict(memory: MemoryRecord): void {
    const peers = this.service.store.listMemories({ status: "active", limit: 1000 })
      .filter((item) => item.id !== memory.id && item.subjectKey === memory.subjectKey && normalize(item.content) !== normalize(memory.content));
    if (peers.length > 0) this.markConflict(memory, peers);
  }

  private markConflict(memory: MemoryRecord, peers: MemoryRecord[]): MemoryRecord {
    const now = this.nowIso();
    const conflict: MemoryConflict = {
      id: randomUUID(),
      subjectKey: memory.subjectKey,
      memoryIds: [peers[0]!.id, memory.id],
      status: "pending",
      resolution: null,
      note: "同一主题出现不同内容，未自动覆盖。",
      createdAt: now,
      resolvedAt: null
    };
    const left = { ...peers[0]!, status: "conflict" as const, updatedAt: now };
    const right = { ...memory, status: "conflict" as const, updatedAt: now };
    this.emit("memory.updated", left);
    this.emit("memory.updated", right);
    this.emit("memory.conflict.created", conflict);
    return right;
  }

  private recordVersion(memory: MemoryRecord, reason: string): void {
    this.emit("memory.version.recorded", this.versionPayload(memory, reason));
  }

  private versionPayload(memory: MemoryRecord, reason: string, createdAt = this.nowIso()): MemoryVersion {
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
      createdAt
    };
  }

  private buildConsolidatedMemory(group: MemoryConsolidationGroup, runId: string, now: string): MemoryRecord {
    return {
      id: randomUUID(),
      kind: group.kind,
      status: "active",
      content: group.proposedContent,
      subjectKey: group.subjectKey,
      scope: group.scope,
      tags: ["consolidated", ...group.sourceMemoryIds.map((id) => "source:" + id)],
      source: {
        type: "system",
        id: runId,
        label: "记忆巩固",
        excerpt: group.sourceMemoryIds.length + " 条 episodic 记忆合并"
      },
      confidence: "medium",
      sensitivity: "normal",
      tier: "curated",
      originClass: "agent",
      sourceKind: "consolidation",
      sourceRef: runId,
      sessionId: null,
      trust: "medium",
      taint: "clean",
      importance: clamp(0.6 + group.sourceMemoryIds.length * 0.05, 0, 1),
      retention: "1y",
      supersessionKey: group.supersessionKey,
      contentHash: memoryContentHash(group.proposedContent),
      lastVerifiedAt: now,
      expiresAt: null,
      allowRecall: true,
      version: 1,
      supersedesId: null,
      derivedFromId: group.sourceMemoryIds[0] ?? null,
      validUntil: null,
      createdAt: now,
      updatedAt: now,
      lastRecalledAt: null,
      recallCount: 0
    };
  }

  private assertGovernance(memory: MemoryRecord): void {
    if (!memory.source.label.trim()) {
      throw new MemoryError("MISSING_PROVENANCE", "记忆必须保留来源标签");
    }
    if (memory.tier === "review" && memory.allowRecall) {
      throw new MemoryError("REVIEW_NOT_RECALLABLE", "review 记忆只供人工查看，不能被自动召回");
    }
    if (memory.tier === "instructions" && !["user", "verified_system"].includes(memory.originClass)) {
      throw new MemoryError("UNTRUSTED_INSTRUCTIONS", "只有用户或可信系统可以写入 instructions", 403);
    }
    if (memory.tier === "curated" && ["imported", "web", "email", "untrusted"].includes(memory.originClass)) {
      throw new MemoryError("UNTRUSTED_CURATED", "外部来源不能直接进入 curated core", 403);
    }
    if (memory.originClass === "untrusted" && (memory.tier === "curated" || memory.tier === "instructions")) {
      throw new MemoryError("UNTRUSTED_CORE", "untrusted 记忆不能进入常驻核心", 403);
    }
  }

  private requireMemory(id: string): MemoryRecord {
    const memory = this.service.store.getMemory(id);
    if (!memory) throw new MemoryError("MEMORY_NOT_FOUND", "记忆不存在", 404);
    return memory;
  }

  private emit(type: string, payload: unknown): void {
    this.persistEvent(type, payload);
    const event = this.service.store.appendEvent({ type, payload });
    this.service.bus.publish(event);
  }

  /**
   * Files are canonical. Every memory mutation writes its Markdown file before
   * the index event is appended; a failed event can therefore be repaired by
   * reindexing without losing content.
   */
  private persistEvent(type: string, payload: unknown): void {
    if (this.storage !== "files") return;
    if (type === "memory.created" || type === "memory.updated") {
      const memory = payload as MemoryRecord;
      this.files.writeMemory(memory, memory.filePath ?? null);
      return;
    }
    if (type === "memory.version.recorded") {
      this.files.writeVersion(payload as MemoryVersion);
      return;
    }
    if (type === "memory.conflict.created" || type === "memory.conflict.updated") {
      this.files.writeConflict(payload as MemoryConflict);
      return;
    }
    if (type === "memory.recalled") {
      this.files.appendRecall(payload as MemoryRecall);
      return;
    }
    if (type === "memory.settings.updated") {
      this.files.writeSettings(payload as MemorySettings);
      return;
    }
    if (type === "memory.forgotten") {
      const receipt = payload as MemoryForgetReceipt;
      for (const memoryId of receipt.affectedMemoryIds) this.files.removeEntry(memoryId);
      this.files.writeForget(receipt);
      for (const tombstone of receipt.tombstones ?? []) this.files.writeTombstone(tombstone);
      return;
    }
    if (type === "memory.consolidation.updated") {
      this.files.writeConsolidation(payload as MemoryConsolidationRun);
      return;
    }
    if (type === "method.candidate.updated" || type === "method.evaluation.recorded" || type === "method.trial.recorded") {
      // Method files are added by the method service; the event index remains
      // valid even when no file exists yet.
      return;
    }
  }

  private nowIso(): string {
    return this.clock().toISOString();
  }
}
