import type {
  McpServerConfig,
  McpServerStatus,
  McpToolDescriptor,
  MemoryConflict,
  MemoryConsolidationRun,
  MemoryForgetReceipt,
  MemoryForgetTombstone,
  MemoryRecall,
  MemoryRecord,
  MemorySettings,
  MemoryVersion,
  RunUsage
} from "@hearth/core";
import type { SQLInputValue } from "node:sqlite";

export type DbRow = Record<string, SQLInputValue>;
export type NewEvent = {
  id?: string;
  type: string;
  taskId?: string | null;
  runId?: string | null;
  payload: unknown;
  createdAt?: string;
};

/** A full rebuildable index snapshot produced from the memory files. */
export interface MemoryIndexSnapshot {
  settings: MemorySettings;
  memories: MemoryRecord[];
  versions: MemoryVersion[];
  conflicts: MemoryConflict[];
  recalls: MemoryRecall[];
  forgets: MemoryForgetReceipt[];
  tombstones: MemoryForgetTombstone[];
  consolidations: MemoryConsolidationRun[];
}

export interface McpServerRecord extends McpServerConfig {
  status: McpServerStatus;
  tools: McpToolDescriptor[];
  error: string | null;
  lastProbeAt: string | null;
  envCipher: string | null;
  headersCipher: string | null;
}

export interface PageOptions {
  limit: number;
  offset: number;
  taskId?: string;
  status?: string;
}

export interface RunAggregate {
  runs: number;
  lastDurationMs: number | null;
  lastUsage: RunUsage | null;
}

export interface NewRunOperation {
  operationId: string;
  runId: string;
  taskId: string;
  toolCallId: string;
  toolName: string;
  argsHash: string;
  effect: string;
  phase?: string;
  attempt?: number;
  beforeDigest?: string | null;
  workspaceDigest?: string | null;
  permissionsDigest?: string | null;
  startedAt?: string;
  updatedAt?: string;
}

export interface RunOperationResource {
  kind: string;
  id: string;
  meta?: Record<string, unknown>;
}

export interface RunOperationRecord {
  operationId: string;
  runId: string;
  taskId: string;
  toolCallId: string;
  toolName: string;
  argsHash: string;
  effect: string;
  phase: string;
  attempt: number;
  beforeDigest: string | null;
  workspaceDigest: string | null;
  permissionsDigest: string | null;
  startedAt: string;
  dispatchedAt: string | null;
  settledAt: string | null;
  resultDigest: string | null;
  outputRef: string | null;
  errorCode: string | null;
  effectRef: string | null;
  receipt: unknown;
  cleanupState: "none" | "pending" | "confirmed" | "failed";
  cleanupAttempts: number;
  resources: RunOperationResource[];
  cleanupError: string | null;
  cleanupAt: string | null;
  updatedAt: string;
}

export interface SettleRunOperationInput {
  operationId: string;
  phase: "settled" | "unknown";
  resultDigest?: string | null;
  outputRef?: string | null;
  errorCode?: string | null;
  effectRef?: string | null;
  receipt?: unknown;
  resources?: RunOperationResource[];
  settledAt?: string;
}

export interface SettleRunOperationCleanupInput {
  operationId: string;
  state: "confirmed" | "failed";
  error?: string | null;
  at?: string;
}
