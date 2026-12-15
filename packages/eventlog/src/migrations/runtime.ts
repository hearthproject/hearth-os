import type { DatabaseSync } from "node:sqlite";
import { CURRENT_SCHEMA_VERSION } from "../schema.ts";

function ensureColumn(db: DatabaseSync, table: string, column: string, type: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<Record<string, unknown>>;
  if (columns.some((row) => String(row.name) === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

/** Runtime-only migrations that are not part of the base schema. */
export function applyRuntimeSchema(db: DatabaseSync, setMeta: (key: string, value: string) => void): void {
    db.exec(`CREATE TABLE IF NOT EXISTS browser_grants (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, domain TEXT NOT NULL, scope TEXT NOT NULL,
      created_at TEXT NOT NULL, expires_at TEXT, max_uses INTEGER, used_count INTEGER NOT NULL DEFAULT 0,
      revoked_at TEXT
    );
    CREATE TABLE IF NOT EXISTS run_operations (
      operation_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      args_hash TEXT NOT NULL,
      effect TEXT NOT NULL,
      phase TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 1,
      before_digest TEXT,
      workspace_digest TEXT,
      permissions_digest TEXT,
      started_at TEXT NOT NULL,
      dispatched_at TEXT,
      settled_at TEXT,
      result_digest TEXT,
      output_ref TEXT,
      error_code TEXT,
      effect_ref TEXT,
      receipt_json TEXT,
      cleanup_state TEXT NOT NULL DEFAULT 'none',
      cleanup_attempts INTEGER NOT NULL DEFAULT 0,
      resources_json TEXT,
      cleanup_error TEXT,
      cleanup_at TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(run_id, tool_call_id)
    );
    CREATE INDEX IF NOT EXISTS run_operations_run_phase_idx ON run_operations(run_id, phase, started_at);`);
    db.exec(`CREATE TABLE IF NOT EXISTS background_processes (
      session_id TEXT PRIMARY KEY,
      task_id TEXT,
      run_id TEXT,
      pid INTEGER,
      start_time TEXT,
      command TEXT NOT NULL,
      output_path TEXT NOT NULL,
      pty INTEGER NOT NULL,
      status TEXT NOT NULL,
      exit_code INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS background_processes_status_idx ON background_processes(status);`);
    ensureColumn(db, "run_operations", "cleanup_state", "TEXT NOT NULL DEFAULT 'none'");
    ensureColumn(db, "run_operations", "cleanup_attempts", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "run_operations", "resources_json", "TEXT");
    ensureColumn(db, "run_operations", "cleanup_error", "TEXT");
    ensureColumn(db, "run_operations", "cleanup_at", "TEXT");
    ensureColumn(db, "conversations", "project_id", "TEXT");
    ensureColumn(db, "events", "origin_instance_id", "TEXT");
    ensureColumn(db, "events", "origin_seq", "INTEGER");
    ensureColumn(db, "runs", "lease_epoch", "INTEGER");
    ensureColumn(db, "tasks", "result_summary", "TEXT");
    ensureColumn(db, "tasks", "waiting_kind", "TEXT");
    ensureColumn(db, "tasks", "conversation_id", "TEXT");
    ensureColumn(db, "tasks", "executor_id", "TEXT");
    ensureColumn(db, "tasks", "generation_id", "TEXT");
    ensureColumn(db, "tasks", "capability_mode", "TEXT");
    ensureColumn(db, "tasks", "task_kind", "TEXT");
    ensureColumn(db, "tasks", "expected_outputs_json", "TEXT");
    ensureColumn(db, "tasks", "verification_json", "TEXT");
    ensureColumn(db, "tasks", "permissions_json", "TEXT");
    ensureColumn(db, "tasks", "pending_input", "TEXT");
    ensureColumn(db, "tasks", "method_id", "TEXT");
    ensureColumn(db, "tasks", "method_version", "INTEGER");
    ensureColumn(db, "tasks", "project_id", "TEXT");
    ensureColumn(db, "tasks", "pinned_at", "TEXT");
    ensureColumn(db, "tasks", "archived_at", "TEXT");
    ensureColumn(db, "tasks", "goal_id", "TEXT");
    ensureColumn(db, "tasks", "mcp_server_ids_json", "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn(db, "mcp_servers", "url", "TEXT");
    ensureColumn(db, "mcp_servers", "header_keys_json", "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn(db, "mcp_servers", "headers_cipher", "TEXT");
    ensureColumn(db, "mcp_servers", "auth_mode", "TEXT NOT NULL DEFAULT 'none'");
    ensureColumn(db, "mcp_servers", "registry_server_id", "TEXT");
    ensureColumn(db, "mcp_servers", "registry_name", "TEXT");
    ensureColumn(db, "mcp_servers", "package_name", "TEXT");
    ensureColumn(db, "mcp_servers", "package_version", "TEXT");
    ensureColumn(db, "mcp_servers", "runtime", "TEXT");
    ensureColumn(db, "mcp_servers", "manifest_json", "TEXT NOT NULL DEFAULT '{}'");
    ensureColumn(db, "task_follow_ups", "origin", "TEXT NOT NULL DEFAULT 'user'");
    ensureColumn(db, "goals", "project_id", "TEXT");
    ensureColumn(db, "goals", "conversation_id", "TEXT");
    ensureColumn(db, "goals", "task_id", "TEXT");
    ensureColumn(db, "goals", "armed", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "goals", "round_count", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "goals", "max_rounds", "INTEGER NOT NULL DEFAULT 24");
    ensureColumn(db, "goals", "no_progress_count", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "goals", "last_progress_digest", "TEXT");
    ensureColumn(db, "goals", "next_wake_at", "TEXT");
    ensureColumn(db, "goals", "stop_reason", "TEXT");
    ensureColumn(db, "goals", "revision", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "goals", "original_objective", "TEXT");
    ensureColumn(db, "goals", "contract_revision", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "goals", "execution_revision", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "goals", "amendments_json", "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn(db, "goals", "execution_json", "TEXT");
    ensureColumn(db, "goals", "pause_reference_json", "TEXT");
    ensureColumn(db, "goals", "commands_approved_at", "TEXT");
    ensureColumn(db, "goal_rounds", "workspace_root", "TEXT");
    ensureColumn(db, "goal_rounds", "out_dir", "TEXT");
    ensureColumn(db, "goal_rounds", "execution_fence_json", "TEXT");
    ensureColumn(db, "tasks", "mode", "TEXT NOT NULL DEFAULT 'build'");
    ensureColumn(db, "tasks", "plan_id", "TEXT");
    ensureColumn(db, "plans", "execution_json", "TEXT");
    ensureColumn(db, "plans", "plan_sha256", "TEXT");
    ensureColumn(db, "plans", "planning_attempt", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "plans", "planning_run_id", "TEXT");
    ensureColumn(db, "plans", "planning_executor_id", "TEXT");
    db.exec(`CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, project_id TEXT,
      title TEXT NOT NULL, objective TEXT NOT NULL, stage TEXT NOT NULL,
      planning_task_id TEXT, execution_task_id TEXT, planning_executor_id TEXT,
      plan_markdown TEXT, plan_path TEXT, revision INTEGER NOT NULL DEFAULT 0,
      execution_json TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      approved_at TEXT, completed_at TEXT, error TEXT
    );
    CREATE INDEX IF NOT EXISTS plans_conversation_idx ON plans(conversation_id, updated_at);
    CREATE INDEX IF NOT EXISTS plans_stage_idx ON plans(stage, updated_at);`);
    ensureColumn(db, "run_checkpoints", "proof_json", "TEXT");
    ensureColumn(db, "run_checkpoints", "event_seq", "INTEGER");
    ensureColumn(db, "tasks", "external_ref", "TEXT");
    ensureColumn(db, "tasks", "request_hash", "TEXT");
    ensureColumn(db, "method_candidates", "generation", "INTEGER");
    ensureColumn(db, "method_candidates", "fingerprint", "TEXT");
    ensureColumn(db, "model_profiles", "context_window_tokens", "INTEGER NOT NULL DEFAULT 128000");
    ensureColumn(db, "model_profiles", "max_output_tokens", "INTEGER NOT NULL DEFAULT 8000");
    ensureColumn(db, "conversation_context_state", "last_usage_json", "TEXT");
    ensureColumn(db, "skills", "trial_task_ids_json", "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn(db, "skills", "source_url", "TEXT");
    ensureColumn(db, "skills", "source_ref", "TEXT");
    ensureColumn(db, "skills", "read_only", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "skills", "permissions_json", "TEXT NOT NULL DEFAULT '{}'");
    ensureColumn(db, "skills", "actions_json", "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn(db, "skills", "last_checked_at", "TEXT");
    ensureColumn(db, "task_proposals", "inputs_json", "TEXT");
    ensureColumn(db, "runs", "executor_id", "TEXT");
    ensureColumn(db, "runs", "checkpoint_seq", "INTEGER");
    ensureColumn(db, "runs", "budget_json", "TEXT");
    ensureColumn(db, "runs", "parent_run_id", "TEXT");
    ensureColumn(db, "runs", "handoff_id", "TEXT");
    ensureColumn(db, "handoffs", "generation", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "handoffs", "source_cursor", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "handoffs", "verification_json", "TEXT");
    ensureColumn(db, "handoffs", "artifact_ref", "TEXT");
    ensureColumn(db, "sync_peers", "token_cipher", "TEXT");
    ensureColumn(db, "sync_peers", "remote_instance_id", "TEXT");
    ensureColumn(db, "conversations", "settings_json", "TEXT");
    ensureColumn(db, "conversations", "deleted_at", "TEXT");
    ensureColumn(db, "conversations", "trash_batch_id", "TEXT");
    ensureColumn(db, "tasks", "budget_override_json", "TEXT");
    ensureColumn(db, "tasks", "harness_variant_id", "TEXT");
    ensureColumn(db, "tasks", "execution_mode", "TEXT");
    ensureColumn(db, "tasks", "deleted_at", "TEXT");
    ensureColumn(db, "tasks", "trash_batch_id", "TEXT");
    ensureColumn(db, "chat_messages", "kind", "TEXT");
    ensureColumn(db, "chat_messages", "task_status", "TEXT");
    ensureColumn(db, "connection_sessions", "disconnect_reason", "TEXT");
    ensureColumn(db, "approvals", "goal_id", "TEXT");
    ensureColumn(db, "approvals", "action_digest", "TEXT");
    ensureColumn(db, "approvals", "permission_mode", "TEXT");
    ensureColumn(db, "approvals", "context", "TEXT");
    ensureColumn(db, "approvals", "max_uses", "INTEGER");
    ensureColumn(db, "approvals", "used_count", "INTEGER");
    ensureColumn(db, "approvals", "approved_by", "TEXT");
    ensureColumn(db, "approvals", "issued_at", "TEXT");
    ensureColumn(db, "approvals", "revoked_at", "TEXT");
    ensureColumn(db, "approvals", "action_json", "TEXT");
    ensureColumn(db, "approvals", "rejection_count", "INTEGER");
    ensureColumn(db, "effects", "goal_id", "TEXT");
    ensureColumn(db, "effects", "effect_type", "TEXT");
    ensureColumn(db, "effects", "replay_policy", "TEXT");
    ensureColumn(db, "effects", "action_digest", "TEXT");
    ensureColumn(db, "effects", "resolved_action_digest", "TEXT");
    ensureColumn(db, "effects", "attempt_count", "INTEGER");
    ensureColumn(db, "effects", "max_attempts", "INTEGER");
    ensureColumn(db, "effects", "lease_owner", "TEXT");
    ensureColumn(db, "effects", "lease_expires_at", "TEXT");
    ensureColumn(db, "effects", "available_at", "TEXT");
    ensureColumn(db, "effects", "provider", "TEXT");
    ensureColumn(db, "effects", "provider_ref", "TEXT");
    ensureColumn(db, "effects", "reconcile_ref", "TEXT");
    ensureColumn(db, "effects", "reconciled_at", "TEXT");
    ensureColumn(db, "effects", "target_key", "TEXT");
    ensureColumn(db, "effects", "suspend_reason", "TEXT");
    ensureColumn(db, "scheduled_jobs", "catch_up_policy", "TEXT NOT NULL DEFAULT 'run_once'");
    ensureColumn(db, "scheduled_jobs", "catch_up_max_runs", "INTEGER NOT NULL DEFAULT 3");
    ensureColumn(db, "scheduled_jobs", "priority", "INTEGER NOT NULL DEFAULT 5");
    ensureColumn(db, "scheduled_jobs", "failure_count", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "scheduled_jobs", "cooldown_until", "TEXT");
    ensureColumn(db, "scheduled_jobs", "delete_after_run", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "scheduled_jobs", "paused_reason", "TEXT");
    ensureColumn(db, "scheduled_job_runs", "effect_id", "TEXT");
    ensureColumn(db, "scheduled_job_runs", "idempotency_key", "TEXT");
    ensureColumn(db, "scheduled_job_runs", "attempt", "INTEGER NOT NULL DEFAULT 1");
    ensureColumn(db, "scheduled_job_runs", "failure_class", "TEXT");
    ensureColumn(db, "scheduled_job_runs", "receipt_json", "TEXT");
    ensureColumn(db, "memory_recalls", "lane", "TEXT NOT NULL DEFAULT 'on_demand'");
    ensureColumn(db, "memory_settings", "preference_capture", "TEXT NOT NULL DEFAULT 'review'");
    ensureColumn(db, "memory_settings", "always_on_max_items", "INTEGER NOT NULL DEFAULT 3");
    ensureColumn(db, "memory_settings", "always_on_max_chars", "INTEGER NOT NULL DEFAULT 1200");
    ensureColumn(db, "memory_settings", "chat_max_items", "INTEGER NOT NULL DEFAULT 4");
    ensureColumn(db, "memory_settings", "task_max_items", "INTEGER NOT NULL DEFAULT 6");
    ensureColumn(db, "memory_settings", "feedback_enabled", "INTEGER NOT NULL DEFAULT 1");
    ensureColumn(db, "memory_settings", "method_auto_learn", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "attention_items", "entity_id", "TEXT");
    ensureColumn(db, "attention_items", "evidence_refs_json", "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn(db, "attention_items", "options_json", "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn(db, "attention_items", "impact", "REAL");
    ensureColumn(db, "attention_items", "urgency", "REAL");
    ensureColumn(db, "attention_items", "confidence", "REAL");
    ensureColumn(db, "attention_items", "reversibility", "TEXT");
    ensureColumn(db, "attention_items", "blast_radius", "TEXT");
    ensureColumn(db, "attention_items", "score", "REAL");
    ensureColumn(db, "attention_items", "aggregation_key", "TEXT");
    ensureColumn(db, "attention_items", "shadowed", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "context_packs", "parent_pack_id", "TEXT");
    for (const table of ["memories", "memory_versions"] as const) {
      ensureColumn(db, table, "tier", "TEXT NOT NULL DEFAULT 'episodic'");
      ensureColumn(db, table, "origin_class", "TEXT NOT NULL DEFAULT 'agent'");
      ensureColumn(db, table, "source_kind", "TEXT NOT NULL DEFAULT 'system'");
      ensureColumn(db, table, "source_ref", "TEXT NOT NULL DEFAULT ''");
      ensureColumn(db, table, "session_id", "TEXT");
      ensureColumn(db, table, "trust", "TEXT NOT NULL DEFAULT 'medium'");
      ensureColumn(db, table, "taint", "TEXT NOT NULL DEFAULT 'clean'");
      ensureColumn(db, table, "importance", "REAL NOT NULL DEFAULT 0.5");
      ensureColumn(db, table, "retention", "TEXT NOT NULL DEFAULT '30d'");
      ensureColumn(db, table, "supersession_key", "TEXT");
      ensureColumn(db, table, "content_hash", "TEXT NOT NULL DEFAULT ''");
      ensureColumn(db, table, "last_verified_at", "TEXT");
      ensureColumn(db, table, "expires_at", "TEXT");
      ensureColumn(db, table, "file_path", "TEXT");
      ensureColumn(db, table, "feedback_score", "REAL NOT NULL DEFAULT 0");
      ensureColumn(db, table, "feedback_at", "TEXT");
    }
    db.exec(`
      DELETE FROM chat_messages
      WHERE kind = 'task_status'
        AND rowid NOT IN (
          SELECT MAX(rowid) FROM chat_messages
          WHERE kind = 'task_status'
          GROUP BY conversation_id, task_id
        );
      CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_task_status_idx
        ON chat_messages(conversation_id, task_id)
        WHERE kind = 'task_status' AND task_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS model_profiles_provider_idx ON model_profiles(provider_id, updated_at);
      CREATE INDEX IF NOT EXISTS settings_migrations_status_idx ON settings_migrations(status, updated_at);
      CREATE INDEX IF NOT EXISTS method_candidates_fingerprint_idx ON method_candidates(fingerprint);
      CREATE UNIQUE INDEX IF NOT EXISTS tasks_external_ref_idx
        ON tasks(external_ref) WHERE external_ref IS NOT NULL;
      CREATE INDEX IF NOT EXISTS approvals_action_digest_idx ON approvals(action_digest);
      CREATE INDEX IF NOT EXISTS effects_target_status_idx ON effects(target_key, status, created_at);
      CREATE INDEX IF NOT EXISTS effects_available_idx ON effects(status, available_at);
      CREATE INDEX IF NOT EXISTS reconcile_queue_status_idx ON reconcile_queue(status, created_at);
      CREATE INDEX IF NOT EXISTS reconcile_queue_task_idx ON reconcile_queue(task_id, status);
      CREATE INDEX IF NOT EXISTS goals_state_idx ON goals(current_state, updated_at);
      CREATE INDEX IF NOT EXISTS goals_wake_idx ON goals(armed, next_wake_at);
      CREATE INDEX IF NOT EXISTS goal_rounds_goal_idx ON goal_rounds(goal_id, round_index);
      CREATE INDEX IF NOT EXISTS goal_rounds_status_idx ON goal_rounds(status, started_at);
      CREATE INDEX IF NOT EXISTS tasks_goal_idx ON tasks(goal_id, created_at);
      CREATE INDEX IF NOT EXISTS goal_completion_reports_goal_idx ON goal_completion_reports(goal_id, checked_at);
      CREATE INDEX IF NOT EXISTS memories_lane_idx ON memories(status, tier, trust, taint, updated_at);
      CREATE INDEX IF NOT EXISTS memories_expiry_idx ON memories(expires_at, status);
      CREATE INDEX IF NOT EXISTS memory_consolidation_runs_status_idx ON memory_consolidation_runs(status, started_at);
      CREATE INDEX IF NOT EXISTS memory_forget_tombstones_hash_idx ON memory_forget_tombstones(content_hash);
      CREATE INDEX IF NOT EXISTS memory_forget_tombstones_memory_idx ON memory_forget_tombstones(memory_id);
      CREATE INDEX IF NOT EXISTS skills_status_idx ON skills(status, pinned, updated_at);
      CREATE INDEX IF NOT EXISTS skill_versions_skill_idx ON skill_versions(skill_id, created_at);
      CREATE INDEX IF NOT EXISTS skill_usage_skill_idx ON skill_usage_events(skill_id, created_at);
      CREATE INDEX IF NOT EXISTS skill_usage_task_idx ON skill_usage_events(task_id, created_at);
      CREATE INDEX IF NOT EXISTS skill_curator_runs_started_idx ON skill_curator_runs(started_at);
      CREATE INDEX IF NOT EXISTS standing_intents_state_idx ON standing_intents(state, updated_at);
      CREATE INDEX IF NOT EXISTS attention_items_status_idx ON attention_items(status, priority, waiting_since);
      CREATE INDEX IF NOT EXISTS attention_items_goal_idx ON attention_items(goal_id, status);
      CREATE INDEX IF NOT EXISTS heartbeat_runs_started_idx ON heartbeat_runs(started_at);
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS plugin_generations (
        generation_id TEXT PRIMARY KEY,
        profile_name TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        activation TEXT NOT NULL,
        generation_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS plugin_generations_created_idx
        ON plugin_generations(created_at, generation_id);
      CREATE INDEX IF NOT EXISTS plugin_generations_hash_idx
        ON plugin_generations(content_hash);
      CREATE TABLE IF NOT EXISTS plugin_operations (
        operation_id TEXT PRIMARY KEY,
        client_request_id TEXT NOT NULL UNIQUE,
        phase TEXT NOT NULL,
        application TEXT,
        old_generation_id TEXT,
        new_generation_id TEXT,
        operation_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS plugin_operations_created_idx
        ON plugin_operations(created_at, operation_id);
      CREATE INDEX IF NOT EXISTS plugin_operations_phase_idx
        ON plugin_operations(phase, updated_at);
      CREATE TABLE IF NOT EXISTS plugin_state (
        namespace TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        generation_id TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(namespace, key)
      );
      CREATE INDEX IF NOT EXISTS plugin_state_generation_idx
        ON plugin_state(generation_id, namespace);
      CREATE TABLE IF NOT EXISTS plugin_secrets (
        namespace TEXT NOT NULL,
        key TEXT NOT NULL,
        ciphertext TEXT NOT NULL,
        generation_id TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(namespace, key)
      );
      CREATE INDEX IF NOT EXISTS plugin_secrets_generation_idx
        ON plugin_secrets(generation_id, namespace);      CREATE TABLE IF NOT EXISTS plugin_change_plans (
        plan_id TEXT PRIMARY KEY,
        base_generation_id TEXT NOT NULL,
        target_profile TEXT NOT NULL,
        status TEXT NOT NULL,
        plan_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS plugin_change_plans_base_idx
        ON plugin_change_plans(base_generation_id, created_at);
      CREATE INDEX IF NOT EXISTS plugin_change_plans_status_idx
        ON plugin_change_plans(status, updated_at);
      CREATE TABLE IF NOT EXISTS plugin_audit (
        id TEXT PRIMARY KEY,
        operation_id TEXT,
        event_type TEXT NOT NULL,
        plugin_id TEXT,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS plugin_audit_operation_idx
        ON plugin_audit(operation_id, created_at);
      CREATE INDEX IF NOT EXISTS plugin_audit_plugin_idx
        ON plugin_audit(plugin_id, created_at);
      CREATE TABLE IF NOT EXISTS plugin_triggers (
        id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, generation_id TEXT NOT NULL,
        trigger_id TEXT NOT NULL, kind TEXT NOT NULL, config_json TEXT NOT NULL,
        enabled INTEGER NOT NULL, next_run_at TEXT, last_fired_at TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(plugin_id, trigger_id)
      );
      CREATE INDEX IF NOT EXISTS plugin_triggers_due_idx ON plugin_triggers(enabled, next_run_at);
      CREATE INDEX IF NOT EXISTS plugin_triggers_generation_idx ON plugin_triggers(generation_id, plugin_id);
      CREATE TABLE IF NOT EXISTS plugin_workflow_runs (
        id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, generation_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL, trigger_id TEXT NOT NULL, input_json TEXT NOT NULL,
        status TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1,
        idempotency_key TEXT NOT NULL UNIQUE, task_id TEXT, output_json TEXT, error TEXT,
        started_at TEXT, settled_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS plugin_workflow_runs_status_idx ON plugin_workflow_runs(status, created_at);
      CREATE INDEX IF NOT EXISTS plugin_workflow_runs_generation_idx ON plugin_workflow_runs(generation_id, status);
      CREATE TABLE IF NOT EXISTS plugin_workflow_step_runs (
        run_id TEXT NOT NULL, step_id TEXT NOT NULL, status TEXT NOT NULL,
        attempt INTEGER NOT NULL, output_json TEXT, error TEXT, started_at TEXT,
        settled_at TEXT, updated_at TEXT NOT NULL, PRIMARY KEY(run_id, step_id)
      );
      CREATE INDEX IF NOT EXISTS plugin_workflow_step_runs_status_idx ON plugin_workflow_step_runs(run_id, status);
    `);
    db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
    setMeta("schemaVersion", String(CURRENT_SCHEMA_VERSION));
}
