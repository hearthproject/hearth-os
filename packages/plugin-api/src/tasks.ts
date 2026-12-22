import type { JsonObject } from "./contracts.ts";

/**
 * A plugin-created task is always attached to a registered local project and
 * runs as a workspace task. The host rejects broader permission profiles.
 */
export interface PluginTaskCreateInputV1 {
  clientRequestId: string;
  projectId: string;
  title: string;
  goal: string;
  executorId?: string;
  capabilityMode?: string;
  expectedOutputs?: string[];
  verification?: JsonObject;
  networkHosts?: string[];
  requestedProfile?: "read-only" | "workspace";
}

export interface PluginTaskProjectSummaryV1 {
  id: string;
  name: string;
  path: string;
  kind: "git" | "folder";
  defaultBranch: string;
  available: boolean;
}

export interface PluginTaskExecutorSummaryV1 {
  id: string;
  name: string;
  description: string;
  capabilities: string[];
  supportsResume: boolean;
}

export interface PluginTaskWorktreeSummaryV1 {
  path: string;
  branch: string;
  baseBranch: string;
  baseSha: string;
  available: boolean;
  dirty: boolean;
  error: string | null;
}

export interface PluginTaskSummaryV1 {
  id: string;
  title: string;
  goal: string;
  status: string;
  projectId: string;
  executorId: string;
  capabilityMode: string;
  profile: "read-only" | "workspace";
  approvalMode: string;
  networkMode: string;
  networkHosts: string[];
  expectedOutputs: string[];
  currentRunId: string | null;
  createdAt: string;
  updatedAt: string;
  nextAction: string | null;
  error: JsonObject | null;
  worktree: PluginTaskWorktreeSummaryV1 | null;
}

export interface PluginTaskCreateResultV1 {
  task: PluginTaskSummaryV1;
  replayed: boolean;
  scheduled: boolean;
}

export interface PluginTaskDetailV1 extends PluginTaskSummaryV1 {
  runs: JsonObject[];
  approvals: JsonObject[];
  artifacts: JsonObject[];
  effects: JsonObject[];
  followUps: JsonObject[];
  checkpoints: JsonObject[];
}

/** Stable methods exposed through the kernel-owned `hearth.tasks` service. */
export interface HearthTasksServiceV1 {
  listProjects(input?: { availableOnly?: boolean }): Promise<PluginTaskProjectSummaryV1[]>;
  listExecutors(): Promise<PluginTaskExecutorSummaryV1[]>;
  create(input: PluginTaskCreateInputV1): Promise<PluginTaskCreateResultV1>;
  list(input?: { status?: string[]; limit?: number }): Promise<PluginTaskSummaryV1[]>;
  get(input: { taskId: string }): Promise<PluginTaskDetailV1>;
  followUp(input: { taskId: string; message: string; clientRequestId: string }): Promise<PluginTaskSummaryV1>;
  cancel(input: { taskId: string; reason?: string; clientRequestId: string }): Promise<PluginTaskSummaryV1>;
}
