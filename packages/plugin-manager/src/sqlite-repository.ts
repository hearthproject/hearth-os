import { randomUUID } from "node:crypto";
import {
  isJsonValue,
  type HearthGenerationV1,
  type JsonValue,
  type PluginChangePlanV1,
  type PluginOperationV1,
  type PluginStateStoreV1
} from "@hearth/plugin-api";
import type { HearthStore } from "@hearth/eventlog";
import type { PluginOperationRepository } from "./manager.ts";

interface OperationRow {
  operation_json: string;
}

interface GenerationRow {
  generation_json: string;
}

interface PlanRow {
  plan_json: string;
}

interface StateRow {
  namespace: string;
  key: string;
  value_json: string;
}

interface AuditRow {
  id: string;
  event_type: string;
  plugin_id: string | null;
  payload_json: string;
  created_at: string;
}

const CURRENT_GENERATION_KEY = "plugin.currentGenerationId";

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

export class SqlitePluginOperationRepository implements PluginOperationRepository {
  constructor(private readonly store: HearthStore) {}

  async save(operation: PluginOperationV1): Promise<void> {
    this.store.db.prepare(`
      INSERT INTO plugin_operations (
        operation_id, client_request_id, phase, application, old_generation_id,
        new_generation_id, operation_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(operation_id) DO UPDATE SET
        phase = excluded.phase,
        application = excluded.application,
        old_generation_id = excluded.old_generation_id,
        new_generation_id = excluded.new_generation_id,
        operation_json = excluded.operation_json,
        updated_at = excluded.updated_at
    `).run(
      operation.operationId,
      operation.clientRequestId,
      operation.phase,
      operation.application,
      operation.oldGenerationId,
      operation.newGenerationId,
      JSON.stringify(operation),
      operation.createdAt,
      operation.updatedAt
    );
  }

  async get(operationId: string): Promise<PluginOperationV1 | null> {
    const row = this.store.db.prepare("SELECT operation_json FROM plugin_operations WHERE operation_id = ?")
      .get(operationId) as OperationRow | undefined;
    return row ? parseJson<PluginOperationV1>(row.operation_json) : null;
  }

  async findByClientRequestId(clientRequestId: string): Promise<PluginOperationV1 | null> {
    const row = this.store.db.prepare("SELECT operation_json FROM plugin_operations WHERE client_request_id = ?")
      .get(clientRequestId) as OperationRow | undefined;
    return row ? parseJson<PluginOperationV1>(row.operation_json) : null;
  }

  async list(limit = 100): Promise<PluginOperationV1[]> {
    const rows = this.store.db.prepare(
      "SELECT operation_json FROM plugin_operations ORDER BY updated_at DESC, operation_id DESC LIMIT ?"
    ).all(Math.max(1, limit)) as unknown as OperationRow[];
    return rows.map((row) => parseJson<PluginOperationV1>(row.operation_json));
  }
}

export interface PluginGenerationRepository {
  save(generation: HearthGenerationV1): Promise<void>;
  get(generationId: string): Promise<HearthGenerationV1 | null>;
  current(): Promise<HearthGenerationV1 | null>;
  setCurrent(generationId: string): Promise<void>;
  list(limit?: number): Promise<HearthGenerationV1[]>;
}

export class SqlitePluginGenerationRepository implements PluginGenerationRepository {
  constructor(private readonly store: HearthStore) {}

  async save(generation: HearthGenerationV1): Promise<void> {
    this.store.db.prepare(`
      INSERT INTO plugin_generations (
        generation_id, profile_name, content_hash, activation, generation_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(generation_id) DO UPDATE SET
        profile_name = excluded.profile_name,
        content_hash = excluded.content_hash,
        activation = excluded.activation,
        generation_json = excluded.generation_json
    `).run(
      generation.generationId,
      generation.profileName,
      generation.contentHash,
      generation.activation,
      JSON.stringify(generation),
      generation.createdAt
    );
  }

  async get(generationId: string): Promise<HearthGenerationV1 | null> {
    const row = this.store.db.prepare("SELECT generation_json FROM plugin_generations WHERE generation_id = ?")
      .get(generationId) as GenerationRow | undefined;
    return row ? parseJson<HearthGenerationV1>(row.generation_json) : null;
  }

  async current(): Promise<HearthGenerationV1 | null> {
    const id = this.store.getMeta(CURRENT_GENERATION_KEY);
    return id ? this.get(id) : null;
  }

  async setCurrent(generationId: string): Promise<void> {
    const existing = await this.get(generationId);
    if (!existing) throw new Error(`Unknown plugin generation: ${generationId}`);
    this.store.setMeta(CURRENT_GENERATION_KEY, generationId);
  }

  async list(limit = 100): Promise<HearthGenerationV1[]> {
    const rows = this.store.db.prepare(
      "SELECT generation_json FROM plugin_generations ORDER BY created_at DESC, generation_id DESC LIMIT ?"
    ).all(Math.max(1, limit)) as unknown as GenerationRow[];
    return rows.map((row) => parseJson<HearthGenerationV1>(row.generation_json));
  }
}

export class SqlitePluginStateStore implements PluginStateStoreV1 {
  constructor(
    private readonly store: HearthStore,
    private readonly generationId: string | null = null,
    private readonly now: () => Date = () => new Date()
  ) {}

  async get<T extends JsonValue>(key: string, fallback: T): Promise<T> {
    const [namespace, localKey] = splitStateKey(key);
    const row = this.store.db.prepare(
      "SELECT value_json FROM plugin_state WHERE namespace = ? AND key = ?"
    ).get(namespace, localKey) as { value_json: string } | undefined;
    return row ? parseJson<T>(row.value_json) : fallback;
  }

  async set(key: string, value: JsonValue): Promise<void> {
    if (!isJsonValue(value)) throw new TypeError("插件状态必须是 JSON 值");
    const [namespace, localKey] = splitStateKey(key);
    this.store.db.prepare(`
      INSERT INTO plugin_state (namespace, key, value_json, generation_id, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(namespace, key) DO UPDATE SET
        value_json = excluded.value_json,
        generation_id = excluded.generation_id,
        updated_at = excluded.updated_at
    `).run(namespace, localKey, JSON.stringify(value), this.generationId, this.now().toISOString());
  }

  async delete(key: string): Promise<void> {
    const [namespace, localKey] = splitStateKey(key);
    this.store.db.prepare("DELETE FROM plugin_state WHERE namespace = ? AND key = ?").run(namespace, localKey);
  }

  async keys(): Promise<string[]> {
    const rows = this.store.db.prepare("SELECT namespace, key FROM plugin_state ORDER BY namespace, key")
      .all() as unknown as StateRow[];
    return rows.map((row) => `${row.namespace}:${row.key}`);
  }
}

function splitStateKey(value: string): [namespace: string, key: string] {
  const separator = value.indexOf(":");
  if (separator <= 0 || separator === value.length - 1) {
    return ["default", value];
  }
  return [value.slice(0, separator), value.slice(separator + 1)];
}

export interface PluginChangePlanRepository {
  save(plan: PluginChangePlanV1, status?: string): Promise<void>;
  get(planId: string): Promise<PluginChangePlanV1 | null>;
  setStatus(planId: string, status: string): Promise<void>;
  list(limit?: number): Promise<PluginChangePlanV1[]>;
}

export class SqlitePluginChangePlanRepository implements PluginChangePlanRepository {
  constructor(private readonly store: HearthStore) {}

  async save(plan: PluginChangePlanV1, status = "pending"): Promise<void> {
    this.store.db.prepare(`
      INSERT INTO plugin_change_plans (
        plan_id, base_generation_id, target_profile, status, plan_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(plan_id) DO UPDATE SET
        status = excluded.status,
        plan_json = excluded.plan_json,
        updated_at = excluded.updated_at
    `).run(
      plan.planId,
      plan.baseGenerationId,
      plan.targetProfile,
      status,
      JSON.stringify(plan),
      plan.createdAt,
      plan.createdAt
    );
  }

  async get(planId: string): Promise<PluginChangePlanV1 | null> {
    const row = this.store.db.prepare("SELECT plan_json FROM plugin_change_plans WHERE plan_id = ?")
      .get(planId) as PlanRow | undefined;
    return row ? parseJson<PluginChangePlanV1>(row.plan_json) : null;
  }

  async setStatus(planId: string, status: string): Promise<void> {
    this.store.db.prepare("UPDATE plugin_change_plans SET status = ?, updated_at = ? WHERE plan_id = ?")
      .run(status, new Date().toISOString(), planId);
  }

  async list(limit = 100): Promise<PluginChangePlanV1[]> {
    const rows = this.store.db.prepare(
      "SELECT plan_json FROM plugin_change_plans ORDER BY updated_at DESC, plan_id DESC LIMIT ?"
    ).all(Math.max(1, limit)) as unknown as PlanRow[];
    return rows.map((row) => parseJson<PluginChangePlanV1>(row.plan_json));
  }
}

export interface PluginAuditRecordV1 {
  id: string;
  eventType: string;
  pluginId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export class SqlitePluginAuditRepository {
  constructor(private readonly store: HearthStore, private readonly now: () => Date = () => new Date()) {}

  record(input: {
    operationId?: string | null;
    eventType: string;
    pluginId?: string | null;
    payload?: Record<string, unknown>;
  }): PluginAuditRecordV1 {
    const record: PluginAuditRecordV1 = {
      id: `paudit_${randomUUID()}`,
      eventType: input.eventType,
      pluginId: input.pluginId ?? null,
      payload: input.payload ?? {},
      createdAt: this.now().toISOString()
    };
    this.store.db.prepare(`
      INSERT INTO plugin_audit (id, operation_id, event_type, plugin_id, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(record.id, input.operationId ?? null, record.eventType, record.pluginId, JSON.stringify(record.payload), record.createdAt);
    return record;
  }

  list(operationId?: string, limit = 200): PluginAuditRecordV1[] {
    const rows = (operationId
      ? this.store.db.prepare(
          "SELECT id, event_type, plugin_id, payload_json, created_at FROM plugin_audit WHERE operation_id = ? ORDER BY created_at DESC LIMIT ?"
        ).all(operationId, Math.max(1, limit))
      : this.store.db.prepare(
          "SELECT id, event_type, plugin_id, payload_json, created_at FROM plugin_audit ORDER BY created_at DESC LIMIT ?"
        ).all(Math.max(1, limit))) as unknown as AuditRow[];
    return rows.map((row) => ({
      id: row.id,
      eventType: row.event_type,
      pluginId: row.plugin_id,
      payload: parseJson<Record<string, unknown>>(row.payload_json),
      createdAt: row.created_at
    }));
  }
}
