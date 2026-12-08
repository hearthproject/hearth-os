import type { MemoryConflict, MemoryConfidence, MemoryConsolidationRun, MemoryForgetReceipt, MemoryKind, MemoryOriginClass, MemoryRecall, MemoryRecord, MemoryRetention, MemorySensitivity, MemorySettings, MemorySourceRef, MemoryTaint, MemoryTier, MemoryTrust } from "@hearth/core";
import type { EmbeddingProvider } from "./library/embedding.ts";

export const DEFAULT_MEMORY_SETTINGS: MemorySettings = {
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
  updatedAt: new Date().toISOString()
};

export const CONFIDENCE_BONUS: Record<MemoryConfidence, number> = { low: 0, medium: 1, high: 2 };

export interface CreateMemoryInput {
  kind: MemoryKind;
  content: string;
  subjectKey: string;
  scope?: string;
  tags?: string[];
  source: MemorySourceRef;
  confidence?: MemoryConfidence;
  sensitivity?: MemorySensitivity;
  allowRecall?: boolean;
  validUntil?: string | null;
  derivedFromId?: string | null;
  tier?: MemoryTier;
  originClass?: MemoryOriginClass;
  sourceKind?: string;
  sourceRef?: string;
  sessionId?: string | null;
  trust?: MemoryTrust;
  taint?: MemoryTaint;
  importance?: number;
  retention?: MemoryRetention;
  supersessionKey?: string | null;
  lastVerifiedAt?: string | null;
  expiresAt?: string | null;
}

export interface CorrectMemoryInput {
  content?: string;
  scope?: string;
  tags?: string[];
  confidence?: MemoryConfidence;
  sensitivity?: MemorySensitivity;
  allowRecall?: boolean;
  validUntil?: string | null;
  reason: string;
}

export interface MemorySettingsPatch {
  autoCapture?: MemorySettings["autoCapture"];
  maxItems?: number;
  maxChars?: number;
  allowSensitive?: boolean;
  preferenceCapture?: MemorySettings["preferenceCapture"];
  alwaysOnMaxItems?: number;
  alwaysOnMaxChars?: number;
  chatMaxItems?: number;
  taskMaxItems?: number;
  feedbackEnabled?: boolean;
  methodAutoLearn?: boolean;
}

export interface MemoryServiceOptions {
  /** Test override for the canonical Markdown directory. */
  memoryDir?: string;
  /** Keep the database as the only store (used only for explicit rollback mode). */
  storage?: "files" | "database";
  /** Optional local embedding model used for the semantic recall lane. */
  embeddingProvider?: EmbeddingProvider | null;
}

export interface ConsolidationInput {
  scope?: string | undefined;
  apply?: boolean | undefined;
  minClusterSize?: number | undefined;
  maxGroups?: number | undefined;
}

export interface RecallInput {
  taskId: string;
  runId?: string | null;
  text?: string;
  scope?: string;
  scopes?: string[];
  maxItems?: number;
  maxChars?: number;
}

export interface RecallConversationInput {
  conversationId: string;
  text?: string;
  scope?: string;
  scopes?: string[];
  maxItems?: number;
  maxChars?: number;
}

export interface SemanticRecallContext {
  modelId: string;
  queryVector: Float32Array;
  vectors: Map<string, Float32Array>;
}

/** Stable, project-id-based namespace for memories shared by project sessions. */
export function projectMemoryScope(projectId: string): string {
  return `project:${projectId}`;
}

export interface RecallResult {
  memories: MemoryRecord[];
  recalls: MemoryRecall[];
  contextPack: string;
  usedChars: number;
  budget: { maxItems: number; maxChars: number };
}

export interface MemoryForgetPreview {
  rootMemoryIds: string[];
  affected: Array<{
    memoryId: string;
    relationship: "direct" | "derived";
    derivationPath: string[];
    subjectKey: string;
    sourceLabel: string;
    contentHash: string;
  }>;
}

export interface ForgetSourceInput {
  sourceId: string;
  reason?: string | undefined;
  dryRun?: boolean | undefined;
}

export interface MemorySnapshot {
  settings: MemorySettings;
  memories: MemoryRecord[];
  conflicts: MemoryConflict[];
  recalls: MemoryRecall[];
  forgets: MemoryForgetReceipt[];
  consolidations: MemoryConsolidationRun[];
}

export class MemoryError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = "MemoryError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
