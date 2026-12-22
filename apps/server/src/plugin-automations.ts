import { createHash, randomUUID } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { resolve } from "node:path";
import { Cron } from "croner";
import type { AgentToolEffect, OperationLedger } from "@hearth/agent-runtime";
import type { EventEnvelope } from "@hearth/core";
import type { HearthStore } from "@hearth/eventlog";
import {
  WorkflowKeyedLockV1,
  topologicalWorkflowSteps,
  type HearthGenerationV1,
  type JsonObject,
  type JsonValue,
  type TriggerContributionV1,
  type WorkflowContributionV1,
  type WorkflowStepV1
} from "@hearth/plugin-api";
import type { HearthService } from "./service.ts";
import type { PluginHost } from "./plugin-host.ts";
import { SqliteOperationLedger } from "./sqlite-operation-ledger.ts";
import type { PluginTaskService } from "./plugin-task-service.ts";

export class PluginAutomationError extends Error {
  constructor(
    readonly code: "TRIGGER_NOT_FOUND" | "TRIGGER_DISABLED" | "TRIGGER_KIND_MISMATCH" | "WORKFLOW_NOT_FOUND",
    message: string,
    readonly statusCode: number
  ) {
    super(message);
    this.name = "PluginAutomationError";
  }
}

export interface PluginTriggerRecord {
  id: string;
  pluginId: string;
  generationId: string;
  triggerId: string;
  kind: TriggerContributionV1["kind"];
  config: JsonObject;
  enabled: boolean;
  nextRunAt: string | null;
  lastFiredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PluginWorkflowRunRecord {
  id: string;
  pluginId: string;
  generationId: string;
  workflowId: string;
  triggerId: string;
  input: JsonObject;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  attempt: number;
  idempotencyKey: string;
  taskId: string | null;
  output: JsonValue | null;
  error: string | null;
  startedAt: string | null;
  settledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface TriggerRow {
  id: string;
  plugin_id: string;
  generation_id: string;
  trigger_id: string;
  kind: string;
  config_json: string;
  enabled: number;
  next_run_at: string | null;
  last_fired_at: string | null;
  created_at: string;
  updated_at: string;
}

interface WorkflowRunRow {
  id: string;
  plugin_id: string;
  generation_id: string;
  workflow_id: string;
  trigger_id: string;
  input_json: string;
  status: PluginWorkflowRunRecord["status"];
  attempt: number;
  idempotency_key: string;
  task_id: string | null;
  output_json: string | null;
  error: string | null;
  started_at: string | null;
  settled_at: string | null;
  created_at: string;
  updated_at: string;
}

interface StepResult {
  status: "passed" | "failed" | "skipped";
  output: JsonValue;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function jsonObject(value: unknown): JsonObject {
  return isObject(value) ? structuredClone(value) as JsonObject : {};
}

function jsonValue(value: unknown): JsonValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map(jsonValue);
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonValue(item)])) as JsonObject;
  return String(value);
}

function findTaskId(value: JsonValue): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const taskId = findTaskId(item);
      if (taskId) return taskId;
    }
    return null;
  }
  if (isObject(value)) {
    if (typeof value.taskId === "string") return value.taskId;
    for (const item of Object.values(value)) {
      const taskId = findTaskId(item);
      if (taskId) return taskId;
    }
  }
  return null;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function sha256(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function triggerFromRow(row: TriggerRow): PluginTriggerRecord {
  return {
    id: row.id,
    pluginId: row.plugin_id,
    generationId: row.generation_id,
    triggerId: row.trigger_id,
    kind: row.kind as TriggerContributionV1["kind"],
    config: JSON.parse(row.config_json) as JsonObject,
    enabled: row.enabled === 1,
    nextRunAt: row.next_run_at,
    lastFiredAt: row.last_fired_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function workflowRunFromRow(row: WorkflowRunRow): PluginWorkflowRunRecord {
  return {
    id: row.id,
    pluginId: row.plugin_id,
    generationId: row.generation_id,
    workflowId: row.workflow_id,
    triggerId: row.trigger_id,
    input: JSON.parse(row.input_json) as JsonObject,
    status: row.status,
    attempt: row.attempt,
    idempotencyKey: row.idempotency_key,
    taskId: row.task_id,
    output: row.output_json === null ? null : JSON.parse(row.output_json) as JsonValue,
    error: row.error,
    startedAt: row.started_at,
    settledAt: row.settled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function nextCronRun(cron: string, timezone: string, from: Date): string | null {
  const instances = cron.split(";").map((value) => value.trim()).filter(Boolean);
  let earliest: Date | null = null;
  for (const expression of instances) {
    const instance = new Cron(expression, { timezone, paused: true });
    try {
      const next = instance.nextRun(from);
      if (next && (!earliest || next.getTime() < earliest.getTime())) earliest = next;
    } finally {
      instance.stop();
    }
  }
  return earliest?.toISOString() ?? null;
}

function configuredTrigger(config: JsonObject, triggerId: string): JsonObject {
  const automation = isObject(config.automation) ? config.automation : {};
  const candidates = [
    ...(Array.isArray(automation.triggers) ? automation.triggers : []),
    automation.trigger,
    config.trigger
  ];
  for (const candidate of candidates) {
    if (!isObject(candidate)) continue;
    const id = typeof candidate.id === "string" ? candidate.id : triggerId;
    if (id === triggerId) return jsonObject(candidate);
  }
  return {};
}

function executeTopological(workflow: WorkflowContributionV1): WorkflowStepV1[] {
  return topologicalWorkflowSteps(workflow.steps);
}

function templateValue(value: unknown, outputs: ReadonlyMap<string, JsonValue>): unknown {
  if (typeof value === "string") {
    const exact = /^\{\{steps\.([A-Za-z0-9_.-]+)\}\}$/.exec(value);
    if (exact) return outputs.get(exact[1]!) ?? null;
    return value.replace(/\{\{steps\.([A-Za-z0-9_.-]+)\}\}/g, (_match, id: string) => String(outputs.get(id) ?? ""));
  }
  if (Array.isArray(value)) return value.map((item) => templateValue(item, outputs));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, templateValue(item, outputs)]));
  return value;
}

function boundedTimeout(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? Math.max(1_000, Math.min(60 * 60_000, number)) : 120_000;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    if (signal.aborted) {
      reject(new Error("workflow 已取消"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolvePromise();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new Error("workflow 已取消"));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

export class PluginAutomationService {
  private readonly host: PluginHost;
  private readonly service: HearthService;
  private readonly store: HearthStore;
  private readonly ledger: OperationLedger;
  private readonly now: () => Date;
  private readonly tickMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly unsubscribes: Array<() => void> = [];
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly running = new Set<Promise<void>>();
  private readonly stepLock = new WorkflowKeyedLockV1();
  private readonly tasks: (() => PluginTaskService | null) | undefined;
  private ticking = false;
  private frozen = true;

  constructor(input: {
    host: PluginHost;
    service: HearthService;
    tasks?: () => PluginTaskService | null;
    tickMs?: number;
    now?: () => Date;
  }) {
    this.host = input.host;
    this.service = input.service;
    this.tasks = input.tasks;
    this.store = input.service.store;
    this.ledger = new SqliteOperationLedger(this.store);
    this.now = input.now ?? (() => new Date());
    this.tickMs = Math.max(1_000, input.tickMs ?? 15_000);
    this.store.db.prepare(`CREATE TABLE IF NOT EXISTS plugin_workflow_step_keys (
      key TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      step_id TEXT NOT NULL,
      status TEXT NOT NULL,
      output_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`).run();
  }

  start(): void {
    if (this.timer) return;
    this.frozen = false;
    this.unsubscribes.push(this.host.onOperation((event) => {
      if (event.type !== "plugin.generation.changed") return;
      void this.syncActiveGeneration().catch((error) => this.audit("plugin.trigger.sync-failed", null, {
        message: error instanceof Error ? error.message : String(error)
      }));
    }));
    this.unsubscribes.push(this.service.bus.subscribe((event) => this.onEvent(event)));
    this.timer = setInterval(() => void this.tick(), this.tickMs);
    void this.syncActiveGeneration().catch((error) => this.audit("plugin.trigger.sync-failed", null, {
      message: error instanceof Error ? error.message : String(error)
    }));
    void this.tick();
  }

  async stop(): Promise<void> {
    this.frozen = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const unsubscribe of this.unsubscribes.splice(0)) unsubscribe();
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
    await Promise.allSettled([...this.running]);
  }

  listTriggers(pluginId?: string): PluginTriggerRecord[] {
    const rows = pluginId
      ? this.store.db.prepare("SELECT * FROM plugin_triggers WHERE plugin_id = ? ORDER BY plugin_id, trigger_id").all(pluginId) as unknown as TriggerRow[]
      : this.store.db.prepare("SELECT * FROM plugin_triggers ORDER BY plugin_id, trigger_id").all() as unknown as TriggerRow[];
    return rows.map(triggerFromRow);
  }

  listWorkflowRuns(limit = 100): PluginWorkflowRunRecord[] {
    return (this.store.db.prepare("SELECT * FROM plugin_workflow_runs ORDER BY created_at DESC LIMIT ?")
      .all(Math.max(1, Math.min(1_000, limit))) as unknown as WorkflowRunRow[]).map(workflowRunFromRow);
  }

  async syncActiveGeneration(): Promise<void> {
    const generation = this.host.generation;
    if (!generation) return;
    const capability = this.host.capabilitiesFor(generation.generationId);
    const active = new Set<string>();
    const now = this.now().toISOString();
    for (const { pluginId, contribution } of capability.triggerEntries) {
      const entry = generation.entries.find((candidate) => candidate.pluginId === pluginId && candidate.enabled);
      if (!entry) continue;
      const config = configuredTrigger(entry.config, contribution.id);
      const rowId = `${pluginId}:${contribution.id}`;
      const declaredWorkflowId = typeof config.workflowId === "string" ? config.workflowId : null;
      const workflowEntry = declaredWorkflowId
        ? capability.workflowEntries.find((candidate) => (
            candidate.contribution.id === declaredWorkflowId
            || `${candidate.pluginId}:${candidate.contribution.id}` === declaredWorkflowId
          ))
        : undefined;
      const runOn = workflowEntry?.contribution.runOn;
      const kindAllowed = !runOn || runOn.includes(contribution.kind);
      if (!kindAllowed) {
        this.audit("plugin.trigger.workflow-runon-blocked", pluginId, {
          triggerId: contribution.id,
          kind: contribution.kind,
          workflowId: declaredWorkflowId
        });
      }
      const enabled = config.enabled !== false && kindAllowed;
      active.add(rowId);
      let nextRunAt: string | null = null;
      if (enabled && contribution.kind === "cron") {
        const cron = typeof config.cron === "string" ? config.cron.trim() : "";
        const timezone = typeof config.timezone === "string" ? config.timezone : "Asia/Shanghai";
        if (!cron) {
          this.audit("plugin.trigger.cron-missing", pluginId, { triggerId: contribution.id });
        } else {
          try {
            nextRunAt = nextCronRun(cron, timezone, this.now());
          } catch (error) {
            this.audit("plugin.trigger.cron-invalid", pluginId, {
              triggerId: contribution.id,
              message: error instanceof Error ? error.message : String(error)
            });
            nextRunAt = null;
          }
        }
      }
      this.store.db.prepare(`INSERT INTO plugin_triggers
        (id, plugin_id, generation_id, trigger_id, kind, config_json, enabled, next_run_at, last_fired_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
        ON CONFLICT(plugin_id, trigger_id) DO UPDATE SET
          generation_id = excluded.generation_id,
          kind = excluded.kind,
          config_json = excluded.config_json,
          enabled = excluded.enabled,
          next_run_at = CASE
            WHEN plugin_triggers.config_json = excluded.config_json
              AND plugin_triggers.enabled = excluded.enabled
              AND plugin_triggers.next_run_at IS NOT NULL
            THEN plugin_triggers.next_run_at
            ELSE excluded.next_run_at
          END,
          updated_at = excluded.updated_at`)
        .run(rowId, pluginId, generation.generationId, contribution.id, contribution.kind, JSON.stringify(config), enabled ? 1 : 0, nextRunAt, now, now);
    }
    const existing = this.store.db.prepare("SELECT id FROM plugin_triggers WHERE enabled = 1").all() as Array<{ id: string }>;
    for (const row of existing) {
      if (active.has(row.id)) continue;
      this.store.db.prepare("UPDATE plugin_triggers SET enabled = 0, next_run_at = NULL, updated_at = ? WHERE id = ?")
        .run(now, row.id);
    }
    this.rebuildFileWatchers(generation, capability.triggerEntries);
  }

  async tick(): Promise<void> {
    if (this.frozen || this.ticking) return;
    this.ticking = true;
    try {
      const now = this.now();
      const due = this.store.db.prepare(`SELECT * FROM plugin_triggers
        WHERE enabled = 1 AND kind = 'cron' AND next_run_at IS NOT NULL AND next_run_at <= ?
        ORDER BY next_run_at LIMIT 20`).all(now.toISOString()) as unknown as TriggerRow[];
      for (const row of due) {
        const trigger = triggerFromRow(row);
        const scheduledFor = row.next_run_at!;
        const cron = typeof trigger.config.cron === "string" ? trigger.config.cron : "";
        const timezone = typeof trigger.config.timezone === "string" ? trigger.config.timezone : "Asia/Shanghai";
        let next: string | null = cron ? nextCronRun(cron, timezone, now) : null;
        const lagMs = now.getTime() - Date.parse(scheduledFor);
        const missedRun = String(trigger.config.missedRun ?? "run-once");
        if (lagMs > 5 * 60_000 && missedRun === "skip") {
          this.audit("plugin.trigger.missed-skipped", trigger.pluginId, { triggerId: trigger.triggerId, scheduledFor });
        } else {
          try {
            this.fire(trigger, { scheduledFor }, `cron:${trigger.id}:${scheduledFor}`);
          } catch (error) {
            this.audit("plugin.trigger.fire-failed", trigger.pluginId, {
              triggerId: trigger.triggerId,
              message: error instanceof Error ? error.message : String(error)
            });
          }
        }
        this.store.db.prepare("UPDATE plugin_triggers SET next_run_at = ?, last_fired_at = ?, updated_at = ? WHERE id = ?")
          .run(next, now.toISOString(), now.toISOString(), row.id);
      }
    } finally {
      this.ticking = false;
    }
  }

  fireManual(pluginId: string, triggerId: string, input: JsonObject = {}, requestId?: string): PluginWorkflowRunRecord {
    const row = this.store.db.prepare("SELECT * FROM plugin_triggers WHERE plugin_id = ? AND trigger_id = ?")
      .get(pluginId, triggerId) as TriggerRow | undefined;
    if (!row) throw new PluginAutomationError("TRIGGER_NOT_FOUND", `插件触发器不存在：${pluginId}/${triggerId}`, 404);
    const trigger = triggerFromRow(row);
    if (!trigger.enabled) throw new PluginAutomationError("TRIGGER_DISABLED", `插件触发器已禁用：${pluginId}/${triggerId}`, 409);
    return this.fire(trigger, input, requestId ?? `manual:${pluginId}:${triggerId}:${randomUUID()}`);
  }

  fireWebhook(pluginId: string, triggerId: string, input: JsonObject = {}, deliveryId?: string): PluginWorkflowRunRecord {
    const row = this.store.db.prepare("SELECT * FROM plugin_triggers WHERE plugin_id = ? AND trigger_id = ?")
      .get(pluginId, triggerId) as TriggerRow | undefined;
    if (!row) throw new PluginAutomationError("TRIGGER_NOT_FOUND", `插件触发器不存在：${pluginId}/${triggerId}`, 404);
    const trigger = triggerFromRow(row);
    if (trigger.kind !== "webhook") throw new PluginAutomationError("TRIGGER_KIND_MISMATCH", `插件触发器不是 webhook：${pluginId}/${triggerId}`, 422);
    if (!trigger.enabled) throw new PluginAutomationError("TRIGGER_DISABLED", `插件触发器已禁用：${pluginId}/${triggerId}`, 409);
    const record = this.fire(trigger, input, deliveryId ? `webhook:${deliveryId}` : `webhook:${pluginId}:${triggerId}:${randomUUID()}`);
    const now = this.now().toISOString();
    this.store.db.prepare("UPDATE plugin_triggers SET last_fired_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, row.id);
    return record;
  }

  getWorkflowRun(id: string): PluginWorkflowRunRecord | null {
    const row = this.store.db.prepare("SELECT * FROM plugin_workflow_runs WHERE id = ?").get(id) as WorkflowRunRow | undefined;
    return row ? workflowRunFromRow(row) : null;
  }

  cancelWorkflowRun(id: string): PluginWorkflowRunRecord | null {
    const row = this.store.db.prepare("SELECT * FROM plugin_workflow_runs WHERE id = ?").get(id) as WorkflowRunRow | undefined;
    if (!row) return null;
    if (row.status === "completed" || row.status === "failed" || row.status === "cancelled") return workflowRunFromRow(row);
    this.controllers.get(id)?.abort(new Error("workflow 已取消"));
    const now = this.now().toISOString();
    if (!this.controllers.has(id)) {
      this.store.db.prepare("UPDATE plugin_workflow_runs SET status = 'cancelled', error = ?, settled_at = ?, updated_at = ? WHERE id = ?")
        .run("workflow 已取消", now, now, id);
    }
    return this.getWorkflowRun(id);
  }
  async waitForIdle(): Promise<void> {
    await Promise.allSettled([...this.running]);
  }

  private fire(trigger: PluginTriggerRecord, input: JsonObject, idempotencyKey: string): PluginWorkflowRunRecord {
    const workflowId = typeof trigger.config.workflowId === "string"
      ? trigger.config.workflowId
      : `${trigger.pluginId}:${trigger.config.workflowId ?? "default"}`;
    const workflowEntry = this.host.capabilitiesFor(trigger.generationId).workflowEntries.find((entry) => (
      entry.contribution.id === workflowId
      || `${entry.pluginId}:${entry.contribution.id}` === workflowId
      || (entry.pluginId === trigger.pluginId && workflowId === `${entry.pluginId}:default`)
    ));
    if (workflowEntry?.contribution.runOn && !workflowEntry.contribution.runOn.includes(trigger.kind)) {
      throw new PluginAutomationError(
        "TRIGGER_KIND_MISMATCH",
        `工作流 ${workflowId} 不允许由 ${trigger.kind} 触发器启动`,
        422
      );
    }
    const id = `pwr_${randomUUID()}`;
    const now = this.now().toISOString();
    const result = this.store.db.prepare(`INSERT OR IGNORE INTO plugin_workflow_runs
      (id, plugin_id, generation_id, workflow_id, trigger_id, input_json, status, attempt, idempotency_key, task_id, output_json, error, started_at, settled_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'queued', 1, ?, NULL, NULL, NULL, NULL, NULL, ?, ?)`)
      .run(id, trigger.pluginId, trigger.generationId, workflowId, trigger.triggerId, JSON.stringify(input), idempotencyKey, now, now);
    const row = this.store.db.prepare("SELECT * FROM plugin_workflow_runs WHERE idempotency_key = ?")
      .get(idempotencyKey) as WorkflowRunRow | undefined;
    if (!row) throw new Error("无法持久化 workflow run");
    const record = workflowRunFromRow(row);
    if (result.changes === 0) return record;
    const release = this.host.retainGeneration(record.generationId);
    const controller = new AbortController();
    this.controllers.set(record.id, controller);
    const promise = this.executeRun(record, controller.signal)
      .catch((error) => {
        if (controller.signal.aborted) this.finishRun(record.id, "cancelled", null, error instanceof Error ? error.message : String(error));
        else this.failRun(record.id, error);
      })
      .finally(() => {
        this.controllers.delete(record.id);
        release();
        void this.host.pruneGenerations();
      });
    this.running.add(promise);
    void promise.finally(() => this.running.delete(promise));
    return record;
  }

  private async executeRun(run: PluginWorkflowRunRecord, signal: AbortSignal): Promise<void> {
    const now = this.now().toISOString();
    this.store.db.prepare("UPDATE plugin_workflow_runs SET status = 'running', started_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, run.id);
    this.audit("plugin.workflow.started", run.pluginId, { runId: run.id, workflowId: run.workflowId, generationId: run.generationId });
    const triggerRow = this.store.db.prepare("SELECT * FROM plugin_triggers WHERE plugin_id = ? AND trigger_id = ?")
      .get(run.pluginId, run.triggerId) as TriggerRow | undefined;
    const triggerConfig = triggerRow ? triggerFromRow(triggerRow).config : {};
    const capability = this.host.capabilitiesFor(run.generationId);
    const workflowEntry = capability.workflowEntries.find((entry) => {
      const id = `${entry.pluginId}:${entry.contribution.id}`;
      return id === run.workflowId || entry.contribution.id === run.workflowId ||
        (entry.pluginId === run.pluginId && run.workflowId === `${entry.pluginId}:default`);
    });
    if (!workflowEntry) {
      const task = await this.createPromptTask(run, triggerConfig, signal);
      this.finishRun(run.id, "completed", { taskId: task.id, mode: "prompt" }, null);
      return;
    }
    const generation = this.host.manager.generations().find((item) => item.generationId === run.generationId);
    const pluginEntry = generation?.entries.find((entry) => entry.pluginId === workflowEntry.pluginId);
    let output: JsonValue;
    if (pluginEntry && pluginEntry.manifest.pluginType !== "declarative") {
      output = await workflowEntry.contribution.run(run.input, {
        generationId: run.generationId,
        signal,
        dryRun: false
      });
    } else {
      output = await this.executeSteps(workflowEntry.contribution, run, signal);
    }
    this.finishRun(run.id, "completed", output, null);
  }

  private async executeSteps(
    workflow: WorkflowContributionV1,
    run: PluginWorkflowRunRecord,
    signal: AbortSignal
  ): Promise<JsonObject> {
    const outputs = new Map<string, JsonValue>();
    for (const step of executeTopological(workflow)) {
      if (signal.aborted) throw new Error("workflow 已取消");
      let result: StepResult = { status: "failed", output: null };
      let attempts = 0;
      let lastError: unknown = null;
      while (attempts <= Math.max(0, Math.min(10, step.retries))) {
        attempts += 1;
        const stepRunId = `${run.id}:${step.id}`;
        const now = this.now().toISOString();
        this.store.db.prepare(`INSERT OR REPLACE INTO plugin_workflow_step_runs
          (run_id, step_id, status, attempt, output_json, error, started_at, settled_at, updated_at)
          VALUES (?, ?, 'running', ?, NULL, NULL, ?, NULL, ?)`)
          .run(run.id, step.id, attempts, now, now);
        try {
          result = await this.executeStepWithPolicy(step, outputs, run, signal);
          lastError = null;
          this.store.db.prepare(`UPDATE plugin_workflow_step_runs SET status = ?, output_json = ?, error = NULL,
            settled_at = ?, updated_at = ? WHERE run_id = ? AND step_id = ?`)
            .run(result.status, JSON.stringify(result.output), this.now().toISOString(), this.now().toISOString(), run.id, step.id);
          break;
        } catch (error) {
          lastError = error;
          this.store.db.prepare(`UPDATE plugin_workflow_step_runs SET status = 'failed', error = ?, settled_at = ?, updated_at = ?
            WHERE run_id = ? AND step_id = ?`)
            .run(error instanceof Error ? error.message : String(error), this.now().toISOString(), this.now().toISOString(), run.id, step.id);
          if (attempts > Math.max(0, Math.min(10, step.retries))) break;
          await sleep(Math.min(5_000, 200 * 2 ** (attempts - 1)), signal);
        }
      }
      if (result.status === "failed") throw lastError ?? new Error(`workflow step ${step.id} 执行失败`);
      outputs.set(step.id, result.output);
    }
    return Object.fromEntries(outputs);
  }

  /**
   * Apply step-level policy before touching the effect:
   * - `idempotencyKey` reuses a previously settled output across runs.
   * - `concurrencyKey` serializes steps that would otherwise race.
   */
  private async executeStepWithPolicy(
    step: WorkflowStepV1,
    outputs: ReadonlyMap<string, JsonValue>,
    run: PluginWorkflowRunRecord,
    signal: AbortSignal
  ): Promise<StepResult> {
    const evaluatedKey = step.idempotencyKey
      ? `${run.workflowId}:${String(templateValue(step.idempotencyKey, outputs))}`
      : null;
    if (evaluatedKey) {
      const row = this.store.db.prepare("SELECT status, output_json FROM plugin_workflow_step_keys WHERE key = ?")
        .get(evaluatedKey) as { status: StepResult["status"]; output_json: string } | undefined;
      if (row) {
        this.audit("plugin.workflow.step-idempotent", run.pluginId, { runId: run.id, stepId: step.id, key: evaluatedKey });
        return { status: row.status, output: jsonValue(JSON.parse(row.output_json)) };
      }
    }
    const work = () => this.executeStep(step, outputs, run, signal);
    const result = step.concurrencyKey
      ? await this.stepLock.run(`${run.workflowId}:${step.concurrencyKey}`, work)
      : await work();
    if (evaluatedKey && result.status !== "failed" && result.status !== "skipped") {
      this.store.db.prepare(`INSERT OR REPLACE INTO plugin_workflow_step_keys
        (key, run_id, step_id, status, output_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(evaluatedKey, run.id, step.id, result.status, JSON.stringify(result.output), this.now().toISOString());
    }
    return result;
  }

  private async executeStep(
    step: WorkflowStepV1,
    outputs: ReadonlyMap<string, JsonValue>,
    run: PluginWorkflowRunRecord,
    signal: AbortSignal
  ): Promise<StepResult> {
    const config = jsonObject(templateValue(step.config, outputs));
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), boundedTimeout(config.timeoutMs ?? step.timeoutMs));
    const forwardAbort = () => timeout.abort();
    signal.addEventListener("abort", forwardAbort, { once: true });
    try {
      switch (step.kind) {
        case "delay": {
          await sleep(Math.max(0, Math.min(24 * 60 * 60_000, Number(config.ms ?? 0))), timeout.signal);
          return { status: "passed", output: jsonValue(config.value ?? null) };
        }
        case "condition": {
          const previous = outputs.get(String(config.step ?? step.dependsOn[0] ?? ""));
          const expected = config.equals;
          const pass = config.operator === "exists"
            ? previous !== undefined && previous !== null
            : config.operator === "not-equals"
              ? stableJson(previous) !== stableJson(expected)
              : stableJson(previous) === stableJson(expected);
          this.audit("plugin.workflow.condition", run.pluginId, { runId: run.id, stepId: step.id, pass });
          return { status: pass ? "passed" : "skipped", output: pass };
        }
        case "transform":
          return { status: "passed", output: jsonValue(config.value ?? config.output ?? null) };
        case "notify": {
          const event = this.store.appendEvent({
            type: "plugin.workflow.notification",
            payload: {
              runId: run.id,
              pluginId: run.pluginId,
              workflowId: run.workflowId,
              stepId: step.id,
              title: String(config.title ?? workflowTitle(step)),
              message: String(config.message ?? "")
            }
          });
          this.service.bus.publish(event);
          return { status: "passed", output: jsonValue({ eventId: event.seq }) };
        }
        case "agent": {
          const prompt = String(config.prompt ?? config.goal ?? "").trim();
          if (!prompt) throw new Error("agent step 必须提供 prompt 或 goal");
          const task = await this.createAutomationTask(run, config, {
            operation: `step:${step.id}`,
            title: String(config.title ?? `插件工作流：${run.workflowId}`),
            prompt,
            expectedOutputs: Array.isArray(config.expectedOutputs)
              ? config.expectedOutputs.filter((item): item is string => typeof item === "string")
              : ["result.md"],
            signal: timeout.signal
          });
          return { status: "passed", output: jsonValue({ taskId: task.id }) };
        }
        case "service": {
          const serviceId = String(config.serviceId ?? "");
          const method = String(config.method ?? "");
          const runtime = this.host.runtimeForGeneration(run.generationId);
          if (!runtime) throw new Error("没有可用插件运行时");
          const service = runtime.resolveService<Record<string, unknown>>(serviceId);
          const implementation = service[method];
          if (typeof implementation !== "function") throw new Error(`服务 ${serviceId} 不提供方法 ${method}`);
          const invocation = serviceId === "hearth.tasks"
            ? {
                caller: { pluginId: run.pluginId, generationId: run.generationId },
                signal: timeout.signal,
                runId: run.id
              }
            : { signal: timeout.signal, runId: run.id };
          const value = await (implementation as (...args: unknown[]) => Promise<unknown>).call(service, config.args ?? null, invocation);
          return { status: "passed", output: jsonValue(value) };
        }
        case "tool": {
          const name = String(config.name ?? config.tool ?? "");
          const capability = this.host.capabilitiesFor(run.generationId);
          const entry = capability.toolEntries.find((candidate) => candidate.contribution.descriptor.name === name);
          if (!entry) throw new Error(`generation ${run.generationId} 中没有工具 ${name}`);
          const descriptor = entry.contribution.descriptor;
          const effect: AgentToolEffect = descriptor.effect === "read" || descriptor.effect === "none"
            ? "read"
            : descriptor.effect === "write"
              ? "local_write"
              : descriptor.effect === "external-side-effect"
                ? "external_write"
                : "unknown";
          const operationId = `${run.id}:${step.id}`;
          await this.ledger.prepare({
            operationId,
            runId: run.id,
            taskId: run.id,
            toolCallId: step.id,
            toolName: name,
            argsHash: sha256(config.arguments ?? {}),
            effect,
            permissionsDigest: sha256({ pluginId: entry.pluginId, generationId: run.generationId })
          });
          await this.ledger.dispatch({ operationId });
          try {
            const value = await entry.contribution.execute(config.arguments ?? {}, {
              taskId: null,
              runId: run.id,
              generationId: run.generationId,
              signal: timeout.signal,
              workspaceRoot: process.cwd(),
              outDir: process.cwd(),
              goalRoot: null,
              fullAccess: false,
              mode: "build",
              permissions: {
                readRoots: [],
                writeRoots: [],
                networkHosts: [],
                tools: [name],
                approvalMode: "workspace",
                networkMode: "deny",
                fullAccess: false
              }
            });
            await this.ledger.settle({
              operationId,
              phase: value.isError ? "unknown" : "settled",
              resultDigest: sha256(value),
              receipt: value.metadata ?? null
            });
            if (value.isError) throw new Error(value.error?.code ?? "workflow tool failed");
            return { status: "passed", output: jsonValue(value.metadata ?? { content: value.content }) };
          } catch (error) {
            await this.ledger.settle({ operationId, phase: "unknown", errorCode: "WORKFLOW_TOOL_FAILED" }).catch(() => undefined);
            throw error;
          }
        }
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", forwardAbort);
    }
  }

  private async createPromptTask(run: PluginWorkflowRunRecord, triggerConfig: JsonObject, signal: AbortSignal) {
    const prompt = String(triggerConfig.prompt ?? run.input.prompt ?? `执行插件 ${run.pluginId} 的自动化`);
    return await this.createAutomationTask(run, triggerConfig, {
      operation: "prompt",
      title: String(triggerConfig.title ?? `插件触发：${run.pluginId}/${run.triggerId}`),
      prompt,
      expectedOutputs: ["result.md"],
      signal
    });
  }

  private async createAutomationTask(
    run: PluginWorkflowRunRecord,
    config: JsonObject,
    input: {
      operation: string;
      title: string;
      prompt: string;
      expectedOutputs: string[];
      signal: AbortSignal;
    }
  ) {
    const tasks = this.tasks?.() ?? null;
    if (!tasks) throw new Error("hearth.tasks 服务不可用，插件自动化不能创建无项目任务");
    const generation = this.host.manager.generations().find((item) => item.generationId === run.generationId);
    const pluginEntry = generation?.entries.find((item) => item.pluginId === run.pluginId);
    const automation = isObject(pluginEntry?.config.automation) ? pluginEntry.config.automation : {};
    const projectId = typeof config.projectId === "string"
      ? config.projectId
      : typeof run.input.projectId === "string"
        ? run.input.projectId
        : typeof automation.projectId === "string"
          ? automation.projectId
          : "";
    if (!projectId.trim()) {
      throw new Error("插件自动化缺少 automation.projectId，不能创建维护任务");
    }
    const executorId = typeof config.executorId === "string" ? config.executorId : "native";
    const capabilityMode = typeof config.capabilityMode === "string" ? config.capabilityMode : "standard";
    const result = await tasks.create({
      clientRequestId: `workflow:${run.id}:${input.operation}`,
      projectId,
      title: input.title,
      goal: input.prompt,
      executorId,
      capabilityMode,
      expectedOutputs: input.expectedOutputs,
      requestedProfile: "workspace"
    }, {
      caller: { pluginId: run.pluginId, generationId: run.generationId },
      signal: input.signal
    });
    return result.task;
  }

  private finishRun(runId: string, status: "completed" | "failed" | "cancelled", output: JsonValue, error: string | { message: string; taskId?: string } | null): void {
    const now = this.now().toISOString();
    const outputValue = output;
    const taskId = findTaskId(outputValue);
    this.store.db.prepare(`UPDATE plugin_workflow_runs SET status = ?, output_json = ?, error = ?, task_id = ?, settled_at = ?, updated_at = ?
      WHERE id = ?`).run(
      status,
      JSON.stringify(outputValue),
      typeof error === "string" ? error : error?.message ?? null,
      taskId,
      now,
      now,
      runId
    );
    const row = this.store.db.prepare("SELECT * FROM plugin_workflow_runs WHERE id = ?").get(runId) as WorkflowRunRow | undefined;
    if (row) this.audit(`plugin.workflow.${status}`, row.plugin_id, { runId, workflowId: row.workflow_id });
  }

  private failRun(runId: string, error: unknown): void {
    this.finishRun(runId, "failed", null, error instanceof Error ? error.message : String(error));
  }

  private onEvent(event: EventEnvelope): void {
    if (this.frozen) return;
    // Internal workflow bookkeeping must never retrigger automations, except the
    // explicit notification event a workflow may emit for its own subscribers.
    if (event.type.startsWith("plugin.workflow.") && event.type !== "plugin.workflow.notification") return;
    const rows = this.store.db.prepare("SELECT * FROM plugin_triggers WHERE enabled = 1 AND kind = 'event'").all() as unknown as TriggerRow[];
    for (const row of rows) {
      const trigger = triggerFromRow(row);
      const eventType = typeof trigger.config.eventType === "string" ? trigger.config.eventType : "";
      if (!eventType || (eventType !== "*" && eventType !== event.type)) continue;
      if (event.type === "plugin.workflow.notification" && trigger.config.allowWorkflowEvents !== true) continue;
      try {
        this.fire(trigger, jsonObject(event.payload), `event:${trigger.id}:${event.seq}`);
      } catch (error) {
        this.audit("plugin.trigger.fire-failed", trigger.pluginId, {
          triggerId: trigger.triggerId,
          message: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }

  private rebuildFileWatchers(
    generation: HearthGenerationV1,
    triggers: Array<{ pluginId: string; contribution: TriggerContributionV1 }>
  ): void {
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    for (const entry of triggers) {
      if (entry.contribution.kind !== "file-change") continue;
      const pluginEntry = generation.entries.find((candidate) => candidate.pluginId === entry.pluginId);
      if (!pluginEntry) continue;
      const config = configuredTrigger(pluginEntry.config, entry.contribution.id);
      if (config.enabled === false) continue;
      const paths = Array.isArray(config.paths) ? config.paths.filter((item): item is string => typeof item === "string") : [];
      for (const path of paths) {
        const absolute = resolve(path);
        const trigger = this.listTriggers(entry.pluginId).find((candidate) => candidate.triggerId === entry.contribution.id);
        if (!trigger) continue;
        try {
          const watcher = watch(absolute, { recursive: config.recursive !== false }, (eventType, filename) => {
            this.fire(trigger, { path: absolute, filename: filename ? String(filename) : null, eventType }, `file:${trigger.id}:${absolute}:${String(filename ?? "")}:${Date.now()}`);
          });
          this.watchers.set(`${entry.pluginId}:${entry.contribution.id}:${absolute}`, watcher);
        } catch (error) {
          this.audit("plugin.trigger.file-watch-failed", entry.pluginId, {
            triggerId: entry.contribution.id,
            path: absolute,
            message: error instanceof Error ? error.message : String(error)
          });
        }
      }
    }
  }

  private audit(type: string, pluginId: string | null, payload: Record<string, unknown>): void {
    const event = this.store.appendEvent({ type, payload: { pluginId, ...payload } });
    this.service.bus.publish(event);
  }
}

function workflowTitle(step: WorkflowStepV1): string {
  return `工作流步骤 ${step.id}`;
}
