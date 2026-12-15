/** SQLite schema and migration baseline, split out of database.ts. */

export const CURRENT_SCHEMA_VERSION = 49;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  task_id TEXT,
  run_id TEXT,
  payload_json TEXT NOT NULL,
  origin_instance_id TEXT,
  origin_seq INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, external_ref TEXT UNIQUE, request_hash TEXT,
  goal_id TEXT,
  template_id TEXT, title TEXT NOT NULL, goal TEXT NOT NULL,
  status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  deadline TEXT, inputs_json TEXT NOT NULL, network_hosts_json TEXT NOT NULL,
  output_dir TEXT NOT NULL, current_run_id TEXT, next_action TEXT, error_json TEXT,
  result_summary TEXT, waiting_kind TEXT, conversation_id TEXT, executor_id TEXT, generation_id TEXT, capability_mode TEXT, task_kind TEXT,
  expected_outputs_json TEXT, verification_json TEXT, permissions_json TEXT, pending_input TEXT,
  method_id TEXT, method_version INTEGER, project_id TEXT, pinned_at TEXT, archived_at TEXT,
  budget_override_json TEXT, harness_variant_id TEXT, deleted_at TEXT, trash_batch_id TEXT,
  mode TEXT NOT NULL DEFAULT 'build', plan_id TEXT,
  mcp_server_ids_json TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS task_worktrees (
  task_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, path TEXT NOT NULL,
  branch TEXT NOT NULL, base_branch TEXT NOT NULL, base_sha TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, objective TEXT NOT NULL, original_objective TEXT,
  constraints_json TEXT NOT NULL, forbidden_actions_json TEXT NOT NULL,
  authority_sources_json TEXT NOT NULL, success_criteria_json TEXT NOT NULL,
  evidence_requirements_json TEXT NOT NULL, budget_json TEXT NOT NULL,
  deadline TEXT, stop_conditions_json TEXT NOT NULL, review_policy TEXT NOT NULL,
  current_state TEXT NOT NULL, next_handoff TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  project_id TEXT, conversation_id TEXT, task_id TEXT, armed INTEGER NOT NULL DEFAULT 0,
  round_count INTEGER NOT NULL DEFAULT 0, max_rounds INTEGER NOT NULL DEFAULT 24,
  no_progress_count INTEGER NOT NULL DEFAULT 0, last_progress_digest TEXT,
  next_wake_at TEXT, stop_reason TEXT, revision INTEGER NOT NULL DEFAULT 0,
  contract_revision INTEGER NOT NULL DEFAULT 0, execution_revision INTEGER NOT NULL DEFAULT 0,
  amendments_json TEXT NOT NULL DEFAULT '[]', execution_json TEXT,
  pause_reference_json TEXT, commands_approved_at TEXT
);
CREATE TABLE IF NOT EXISTS goal_rounds (
  id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, task_id TEXT NOT NULL,
  round_index INTEGER NOT NULL, run_ids_json TEXT NOT NULL, status TEXT NOT NULL,
  started_at TEXT NOT NULL, ended_at TEXT, summary TEXT, intent_json TEXT,
  artifact_refs_json TEXT NOT NULL, evidence_refs_json TEXT NOT NULL,
  usage_json TEXT, progress_digest TEXT, verifier_json TEXT,
  workspace_root TEXT, out_dir TEXT, execution_fence_json TEXT,
  UNIQUE(goal_id, round_index)
);
CREATE TABLE IF NOT EXISTS goal_completion_reports (
  goal_id TEXT NOT NULL, task_id TEXT NOT NULL, verdict TEXT NOT NULL, summary TEXT NOT NULL,
  criteria_json TEXT NOT NULL, evidence_refs_json TEXT NOT NULL, missing_evidence_json TEXT NOT NULL,
  forbidden_actions_json TEXT NOT NULL, checked_at TEXT NOT NULL,
  PRIMARY KEY (goal_id, task_id, checked_at)
);
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, project_id TEXT,
  title TEXT NOT NULL, objective TEXT NOT NULL, stage TEXT NOT NULL,
  planning_task_id TEXT, execution_task_id TEXT, planning_executor_id TEXT,
  plan_markdown TEXT, plan_path TEXT, revision INTEGER NOT NULL DEFAULT 0,
  plan_sha256 TEXT, planning_attempt INTEGER NOT NULL DEFAULT 0,
  planning_run_id TEXT, execution_json TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  approved_at TEXT, completed_at TEXT, error TEXT
);
CREATE INDEX IF NOT EXISTS plans_conversation_idx ON plans(conversation_id, updated_at);
CREATE INDEX IF NOT EXISTS plans_stage_idx ON plans(stage, updated_at);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  settings_json TEXT, project_id TEXT, deleted_at TEXT, trash_batch_id TEXT
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL,
  content TEXT NOT NULL, task_id TEXT, attachments_json TEXT NOT NULL,
  created_at TEXT NOT NULL, kind TEXT, task_status TEXT
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, attempt INTEGER NOT NULL, status TEXT NOT NULL,
  thread_id TEXT, workspace TEXT NOT NULL, started_at TEXT, ended_at TEXT,
  failure_json TEXT, usage_json TEXT, lease_epoch INTEGER, created_at TEXT NOT NULL,
  executor_id TEXT, checkpoint_seq INTEGER, budget_json TEXT
);
CREATE TABLE IF NOT EXISTS task_proposals (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, title TEXT NOT NULL, goal TEXT NOT NULL,
  executor_id TEXT NOT NULL, task_kind TEXT NOT NULL, expected_outputs_json TEXT NOT NULL,
  permissions_json TEXT NOT NULL, inputs_json TEXT, reason TEXT NOT NULL, status TEXT NOT NULL,
  expires_at TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT
);
CREATE TABLE IF NOT EXISTS task_follow_ups (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, conversation_id TEXT,
  content TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'user',
  applied_run_id TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS run_checkpoints (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL, task_id TEXT NOT NULL, seq INTEGER NOT NULL,
  kind TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, usage_json TEXT,
  created_at TEXT NOT NULL, proof_json TEXT, event_seq INTEGER, UNIQUE(run_id, seq)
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
CREATE TABLE IF NOT EXISTS background_processes (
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
CREATE INDEX IF NOT EXISTS background_processes_status_idx ON background_processes(status);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, run_id TEXT NOT NULL, kind TEXT NOT NULL,
  summary TEXT NOT NULL, target_json TEXT NOT NULL, preview_json TEXT NOT NULL,
  parameter_hash TEXT NOT NULL, status TEXT NOT NULL, expires_at TEXT NOT NULL,
  decided_at TEXT, effect_id TEXT, created_at TEXT NOT NULL,
  goal_id TEXT, action_digest TEXT, permission_mode TEXT, context TEXT,
  max_uses INTEGER, used_count INTEGER, approved_by TEXT, issued_at TEXT,
  revoked_at TEXT, action_json TEXT, rejection_count INTEGER
);
CREATE TABLE IF NOT EXISTS browser_grants (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, domain TEXT NOT NULL, scope TEXT NOT NULL,
  created_at TEXT NOT NULL, expires_at TEXT, max_uses INTEGER, used_count INTEGER NOT NULL DEFAULT 0,
  revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS effects (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, approval_id TEXT NOT NULL, kind TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL, target_json TEXT NOT NULL,
  receipt_json TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  goal_id TEXT, effect_type TEXT, replay_policy TEXT, action_digest TEXT,
  resolved_action_digest TEXT, attempt_count INTEGER, max_attempts INTEGER,
  lease_owner TEXT, lease_expires_at TEXT, available_at TEXT, provider TEXT,
  provider_ref TEXT, reconcile_ref TEXT, reconciled_at TEXT, target_key TEXT,
  suspend_reason TEXT
);
CREATE TABLE IF NOT EXISTS reconcile_queue (
  id TEXT PRIMARY KEY, effect_id TEXT NOT NULL UNIQUE, task_id TEXT NOT NULL,
  goal_id TEXT, target_key TEXT, summary TEXT NOT NULL, status TEXT NOT NULL,
  reason TEXT NOT NULL, attempted_json TEXT NOT NULL, risk TEXT NOT NULL,
  suggested_actions_json TEXT NOT NULL, provider TEXT, check_count INTEGER NOT NULL,
  resolution_note TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, run_id TEXT NOT NULL, relative_path TEXT NOT NULL,
  absolute_path TEXT NOT NULL, mime_type TEXT NOT NULL, sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, provider TEXT NOT NULL, display_name TEXT NOT NULL,
  account TEXT, root_path TEXT, allowed_hosts_json TEXT NOT NULL, status TEXT NOT NULL,
  read_only INTEGER NOT NULL, item_count INTEGER NOT NULL, last_read_at TEXT,
  last_error_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS source_items (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL, item_key TEXT NOT NULL, label TEXT NOT NULL,
  locator TEXT NOT NULL, content_path TEXT, content_hash TEXT, bytes INTEGER NOT NULL,
  title TEXT, status TEXT NOT NULL, coverage_json TEXT NOT NULL, duplicate_of TEXT,
  error_json TEXT, fetched_at TEXT NOT NULL, UNIQUE(source_id, item_key)
);
CREATE TABLE IF NOT EXISTS outbox_drafts (
  id TEXT PRIMARY KEY, account TEXT NOT NULL, to_json TEXT NOT NULL, cc_json TEXT NOT NULL,
  bcc_json TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  attachments_json TEXT NOT NULL, status TEXT NOT NULL, task_id TEXT, approval_id TEXT,
  effect_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  submitted_at TEXT, discarded_at TEXT
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, pairing_request_id TEXT NOT NULL, name TEXT NOT NULL,
  platform TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE, capabilities_json TEXT NOT NULL,
  last_seen_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pairing_requests (
  id TEXT PRIMARY KEY, code TEXT NOT NULL, secret_hash TEXT NOT NULL,
  device_token_hash TEXT NOT NULL, name TEXT NOT NULL, platform TEXT NOT NULL,
  version TEXT NOT NULL, requested_apps_json TEXT NOT NULL,
  requested_capabilities_json TEXT NOT NULL, status TEXT NOT NULL, device_id TEXT,
  expires_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS desktop_sessions (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, status TEXT NOT NULL,
  control_epoch INTEGER NOT NULL, current_frame_id TEXT, last_error TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, terminated_at TEXT
);
CREATE TABLE IF NOT EXISTS desktop_frames (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, session_id TEXT NOT NULL,
  mime_type TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
  sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, storage_path TEXT NOT NULL,
  active_app TEXT NOT NULL, window_title TEXT NOT NULL, captured_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS desktop_commands (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, session_id TEXT NOT NULL,
  kind TEXT NOT NULL, status TEXT NOT NULL, frame_id TEXT, control_epoch INTEGER NOT NULL,
  payload_json TEXT NOT NULL, result_json TEXT, error TEXT, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, completed_at TEXT
);
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS proactive_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, mode TEXT NOT NULL,
  daily_limit INTEGER NOT NULL, quiet_start TEXT NOT NULL, quiet_end TEXT NOT NULL,
  cooldown_minutes INTEGER NOT NULL, aggregate_window_minutes INTEGER NOT NULL,
  paused_until TEXT, triggers_json TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS suggestions (
  id TEXT PRIMARY KEY, trigger_kind TEXT NOT NULL, dedupe_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL, why_now TEXT NOT NULL, suggested_action TEXT NOT NULL,
  expected_impact TEXT NOT NULL, estimated_cost TEXT NOT NULL, risk_level TEXT NOT NULL,
  requires_approval INTEGER NOT NULL, autonomy TEXT NOT NULL, status TEXT NOT NULL,
  priority INTEGER NOT NULL, source_json TEXT NOT NULL, evidence_json TEXT NOT NULL,
  occurrence_count INTEGER NOT NULL, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  notified_at TEXT, snooze_until TEXT, expires_at TEXT, task_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS suggestion_events (
  id TEXT PRIMARY KEY, suggestion_id TEXT NOT NULL, action TEXT NOT NULL,
  payload_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1), auto_capture TEXT NOT NULL,
  max_items INTEGER NOT NULL, max_chars INTEGER NOT NULL, allow_sensitive INTEGER NOT NULL,
  preference_capture TEXT NOT NULL DEFAULT 'review',
  always_on_max_items INTEGER NOT NULL DEFAULT 3,
  always_on_max_chars INTEGER NOT NULL DEFAULT 1200,
  chat_max_items INTEGER NOT NULL DEFAULT 4,
  task_max_items INTEGER NOT NULL DEFAULT 6,
  feedback_enabled INTEGER NOT NULL DEFAULT 1,
  method_auto_learn INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, content TEXT NOT NULL,
  subject_key TEXT NOT NULL, scope TEXT NOT NULL, tags_json TEXT NOT NULL,
  source_json TEXT NOT NULL, confidence TEXT NOT NULL, sensitivity TEXT NOT NULL,
  allow_recall INTEGER NOT NULL, version INTEGER NOT NULL, supersedes_id TEXT,
  derived_from_id TEXT, valid_until TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  last_recalled_at TEXT, recall_count INTEGER NOT NULL,
  tier TEXT NOT NULL DEFAULT 'episodic', origin_class TEXT NOT NULL DEFAULT 'agent',
  source_kind TEXT NOT NULL DEFAULT 'system', source_ref TEXT NOT NULL DEFAULT '', session_id TEXT,
  trust TEXT NOT NULL DEFAULT 'medium', taint TEXT NOT NULL DEFAULT 'clean',
  importance REAL NOT NULL DEFAULT 0.5, retention TEXT NOT NULL DEFAULT '30d',
  supersession_key TEXT, content_hash TEXT NOT NULL DEFAULT '', last_verified_at TEXT, expires_at TEXT,
  file_path TEXT, feedback_score REAL NOT NULL DEFAULT 0, feedback_at TEXT
);
CREATE TABLE IF NOT EXISTS memory_versions (
  id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, version INTEGER NOT NULL,
  content TEXT NOT NULL, status TEXT NOT NULL, source_json TEXT NOT NULL,
  confidence TEXT NOT NULL, sensitivity TEXT NOT NULL, allow_recall INTEGER NOT NULL,
  scope TEXT NOT NULL, tags_json TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'episodic', origin_class TEXT NOT NULL DEFAULT 'agent',
  source_kind TEXT NOT NULL DEFAULT 'system', source_ref TEXT NOT NULL DEFAULT '', session_id TEXT,
  trust TEXT NOT NULL DEFAULT 'medium', taint TEXT NOT NULL DEFAULT 'clean',
  importance REAL NOT NULL DEFAULT 0.5, retention TEXT NOT NULL DEFAULT '30d',
  supersession_key TEXT, content_hash TEXT NOT NULL DEFAULT '', last_verified_at TEXT, expires_at TEXT,
  UNIQUE(memory_id, version)
);
CREATE TABLE IF NOT EXISTS memory_conflicts (
  id TEXT PRIMARY KEY, subject_key TEXT NOT NULL, memory_ids_json TEXT NOT NULL,
  status TEXT NOT NULL, resolution TEXT, note TEXT NOT NULL,
  created_at TEXT NOT NULL, resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS memory_recalls (
  id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, task_id TEXT NOT NULL, run_id TEXT,
  lane TEXT NOT NULL DEFAULT 'on_demand', reason TEXT NOT NULL, score REAL NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_forget_receipts (
  id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, affected_memory_ids_json TEXT NOT NULL,
  reason TEXT NOT NULL, redacted_versions INTEGER NOT NULL, redacted_events INTEGER NOT NULL,
  targets_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_forget_tombstones (
  id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, content_hash TEXT NOT NULL,
  subject_key TEXT NOT NULL, source_kind TEXT NOT NULL, source_ref TEXT NOT NULL,
  reason TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_consolidation_runs (
  id TEXT PRIMARY KEY, status TEXT NOT NULL, dry_run INTEGER NOT NULL, scope TEXT,
  groups_json TEXT NOT NULL, sources_json TEXT NOT NULL, applied_memory_ids_json TEXT NOT NULL,
  skipped_json TEXT NOT NULL, error TEXT, report TEXT NOT NULL,
  started_at TEXT NOT NULL, completed_at TEXT
);
CREATE TABLE IF NOT EXISTS context_items (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  conversation_id TEXT,
  task_id TEXT NOT NULL,
  run_id TEXT,
  executor_id TEXT,
  kind TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  content_ref TEXT,
  sha256 TEXT,
  tokens INTEGER NOT NULL,
  sensitivity TEXT NOT NULL,
  provenance_json TEXT NOT NULL,
  parent_id TEXT,
  executor_event_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_context_state (
  task_id TEXT PRIMARY KEY,
  summary TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  completed_json TEXT NOT NULL,
  failed_json TEXT NOT NULL,
  artifacts_json TEXT NOT NULL,
  open_questions_json TEXT NOT NULL,
  last_failure_json TEXT,
  handoff_count INTEGER NOT NULL,
  summary_seq INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_context_state (
  conversation_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  summary TEXT NOT NULL,
  summary_json TEXT,
  first_kept_message_id TEXT,
  last_summarized_at TEXT,
  tokens_before INTEGER NOT NULL,
  tokens_after INTEGER NOT NULL,
  last_usage_json TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_compactions (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  trigger TEXT NOT NULL,
  status TEXT NOT NULL,
  summary TEXT,
  covered_json TEXT NOT NULL,
  first_kept_message_id TEXT,
  tokens_before INTEGER NOT NULL,
  tokens_after INTEGER,
  model TEXT,
  usage_json TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS conversation_compactions_conversation_idx
  ON conversation_compactions(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS handoffs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  from_run_id TEXT NOT NULL,
  to_run_id TEXT,
  from_executor TEXT NOT NULL,
  to_executor TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0,
  source_cursor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  diagnosis_json TEXT,
  packet_json TEXT,
  verification_json TEXT,
  artifact_ref TEXT,
  context_watermark_seq INTEGER NOT NULL,
  initiated_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS delegation_jobs (
  id TEXT PRIMARY KEY,
  parent_task_id TEXT NOT NULL,
  parent_run_id TEXT,
  child_task_id TEXT,
  child_run_id TEXT,
  goal_slice TEXT NOT NULL,
  target_executor TEXT NOT NULL,
  context_pack_ref TEXT NOT NULL,
  context_pack_json TEXT NOT NULL,
  workspace_policy TEXT NOT NULL,
  permissions_json TEXT NOT NULL,
  tool_policy_json TEXT NOT NULL,
  network_policy_json TEXT NOT NULL,
  budget_json TEXT NOT NULL,
  deadline TEXT,
  result_schema_ref TEXT,
  status TEXT NOT NULL,
  depth INTEGER NOT NULL DEFAULT 1,
  idempotency_key TEXT NOT NULL UNIQUE,
  lease_owner TEXT,
  lease_expires_at TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,
  result_json TEXT,
  verification_json TEXT,
  failure_json TEXT,
  cancel_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS channel_deliveries (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  external_id TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  direction TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  last_attempt_at TEXT,
  processed_at TEXT,
  effect_id TEXT,
  receipt_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(channel, external_id, direction)
);
CREATE TABLE IF NOT EXISTS channel_cursors (
  channel TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  generation INTEGER NOT NULL,
  cursor INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(channel, thread_key)
);
CREATE TABLE IF NOT EXISTS context_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  settings_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS model_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  protocol TEXT NOT NULL,
  base_url TEXT NOT NULL,
  model TEXT NOT NULL,
  context_window_tokens INTEGER NOT NULL DEFAULT 128000,
  max_output_tokens INTEGER NOT NULL DEFAULT 8000,
  api_key_cipher TEXT,
  is_local INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS local_projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
  default_branch TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, transport TEXT NOT NULL, command TEXT NOT NULL,
  args_json TEXT NOT NULL, url TEXT, env_keys_json TEXT NOT NULL, env_cipher TEXT,
  header_keys_json TEXT NOT NULL DEFAULT '[]', headers_cipher TEXT,
  auth_mode TEXT NOT NULL DEFAULT 'none', registry_server_id TEXT, registry_name TEXT,
  package_name TEXT, package_version TEXT, runtime TEXT, manifest_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL, tools_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'unchecked',
  error TEXT, last_probe_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS executor_model_bindings (
  executor_id TEXT PRIMARY KEY,
  profile_id TEXT,
  protocol_override TEXT,
  model_override TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings_migrations (
  id TEXT PRIMARY KEY,
  source_path TEXT NOT NULL,
  backup_path TEXT,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS method_candidates (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, summary TEXT NOT NULL, applicability TEXT NOT NULL,
  steps_json TEXT NOT NULL, source_task_ids_json TEXT NOT NULL, template_id TEXT,
  status TEXT NOT NULL, version INTEGER NOT NULL, generation INTEGER, fingerprint TEXT,
  previous_version_id TEXT,
  allowed_capabilities_json TEXT NOT NULL, guardrails_json TEXT NOT NULL,
  baseline_json TEXT NOT NULL, trial_json TEXT NOT NULL, evaluation_verdict TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, adopted_at TEXT, retired_at TEXT
);
CREATE TABLE IF NOT EXISTS method_evaluations (
  id TEXT PRIMARY KEY, method_id TEXT NOT NULL, method_version INTEGER NOT NULL,
  baseline_task_ids_json TEXT NOT NULL, trial_task_ids_json TEXT NOT NULL,
  baseline_json TEXT NOT NULL, trial_json TEXT NOT NULL, verdict TEXT NOT NULL,
  notes TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS method_trials (
  id TEXT PRIMARY KEY, method_id TEXT NOT NULL, method_version INTEGER NOT NULL,
  task_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS method_applications (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, run_id TEXT NOT NULL,
  method_id TEXT NOT NULL, method_version INTEGER NOT NULL,
  selection TEXT NOT NULL, prompt_sha256 TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY, method_id TEXT, method_version INTEGER, name TEXT NOT NULL, version TEXT NOT NULL,
  status TEXT NOT NULL, pinned INTEGER NOT NULL, path TEXT NOT NULL, content_hash TEXT NOT NULL,
  manifest_json TEXT NOT NULL, origin TEXT NOT NULL, source_task_ids_json TEXT NOT NULL,
  trial_task_ids_json TEXT NOT NULL DEFAULT '[]',
  previous_version_id TEXT, change_report TEXT NOT NULL, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, adopted_at TEXT, last_used_at TEXT, archived_at TEXT,
  archive_reason TEXT, previous_status TEXT,
  source_url TEXT, source_ref TEXT, read_only INTEGER NOT NULL DEFAULT 0,
  permissions_json TEXT NOT NULL DEFAULT '{}', actions_json TEXT NOT NULL DEFAULT '[]',
  last_checked_at TEXT
);
CREATE TABLE IF NOT EXISTS skill_versions (
  id TEXT PRIMARY KEY, skill_id TEXT NOT NULL, version TEXT NOT NULL,
  manifest_json TEXT NOT NULL, content_hash TEXT NOT NULL, path TEXT NOT NULL,
  method_id TEXT, method_version INTEGER, change_report TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS skill_usage_events (
  id TEXT PRIMARY KEY, skill_id TEXT NOT NULL, task_id TEXT, run_id TEXT,
  status TEXT NOT NULL, source TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS skill_curator_runs (
  id TEXT PRIMARY KEY, status TEXT NOT NULL, dry_run INTEGER NOT NULL,
  started_at TEXT NOT NULL, ended_at TEXT, actions_json TEXT NOT NULL,
  backup_path TEXT, report TEXT NOT NULL, rolled_back_at TEXT
);
CREATE TABLE IF NOT EXISTS standing_intents (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, description TEXT NOT NULL,
  trigger_entries_json TEXT NOT NULL, scope_json TEXT NOT NULL, action TEXT NOT NULL,
  cooldown_seconds INTEGER NOT NULL, max_fires INTEGER NOT NULL, fire_count INTEGER NOT NULL,
  state TEXT NOT NULL, expires_at TEXT NOT NULL, last_fired_at TEXT, last_matched_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attention_items (
  id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
  priority INTEGER NOT NULL, critical INTEGER NOT NULL, title TEXT NOT NULL,
  waiting_on TEXT NOT NULL, waiting_since TEXT NOT NULL, next_action TEXT NOT NULL,
  consequence TEXT NOT NULL, why_now TEXT NOT NULL, goal_id TEXT, task_id TEXT,
  intent_id TEXT, source TEXT NOT NULL, status TEXT NOT NULL, snooze_until TEXT,
  entity_id TEXT, evidence_refs_json TEXT NOT NULL DEFAULT '[]',
  options_json TEXT NOT NULL DEFAULT '[]', impact REAL, urgency REAL, confidence REAL,
  reversibility TEXT, blast_radius TEXT, score REAL, aggregation_key TEXT,
  shadowed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS heartbeat_runs (
  id TEXT PRIMARY KEY, decision TEXT NOT NULL, trigger_kinds_json TEXT NOT NULL,
  attention_ids_json TEXT NOT NULL, reason TEXT NOT NULL, started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_peers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT NOT NULL, status TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE, last_pull_seq INTEGER NOT NULL, last_pull_at TEXT,
  last_error TEXT, token_cipher TEXT, remote_instance_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_conflicts (
  id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
  local_updated_at TEXT, remote_updated_at TEXT, local_payload_json TEXT NOT NULL,
  remote_payload_json TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS task_leases (
  task_id TEXT PRIMARY KEY, owner_instance_id TEXT NOT NULL, owner_device_id TEXT,
  epoch INTEGER NOT NULL, expires_at TEXT NOT NULL, heartbeat_at TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS maintenance_runs (
  id TEXT PRIMARY KEY, started_at TEXT NOT NULL, ended_at TEXT, status TEXT NOT NULL,
  actions_json TEXT NOT NULL, error TEXT
);
CREATE TABLE IF NOT EXISTS backup_records (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, path TEXT NOT NULL, bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, prompt TEXT NOT NULL, cron TEXT NOT NULL,
  timezone TEXT NOT NULL, enabled INTEGER NOT NULL, conversation_id TEXT NOT NULL,
  executor_id TEXT NOT NULL, approval_mode TEXT NOT NULL, task_kind TEXT NOT NULL,
  next_run_at TEXT, last_run_at TEXT, last_task_id TEXT, last_status TEXT,
  catch_up_policy TEXT NOT NULL DEFAULT 'run_once', catch_up_max_runs INTEGER NOT NULL DEFAULT 3,
  priority INTEGER NOT NULL DEFAULT 5, failure_count INTEGER NOT NULL DEFAULT 0,
  cooldown_until TEXT, delete_after_run INTEGER NOT NULL DEFAULT 0, paused_reason TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduled_job_runs (
  id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, scheduled_for TEXT NOT NULL,
  task_id TEXT, effect_id TEXT, idempotency_key TEXT, attempt INTEGER NOT NULL DEFAULT 1,
  failure_class TEXT, receipt_json TEXT,
  status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(schedule_id, scheduled_for)
);
CREATE TABLE IF NOT EXISTS connection_sessions (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, user_id TEXT NOT NULL,
  generation INTEGER NOT NULL, cursor INTEGER, scopes_json TEXT NOT NULL,
  pending_scopes_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL, last_error TEXT,
  connected_at TEXT NOT NULL, expires_at TEXT NOT NULL, last_heartbeat_at TEXT NOT NULL,
  cursor_at TEXT NOT NULL, disconnected_at TEXT, disconnect_reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(device_id, user_id)
);
CREATE TABLE IF NOT EXISTS connection_outbox (
  id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, generation INTEGER NOT NULL,
  device_id TEXT NOT NULL, user_id TEXT NOT NULL, scope TEXT NOT NULL, kind TEXT NOT NULL,
  idempotency_key TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL, error TEXT,
  effect_id TEXT, result_json TEXT, submitted_at TEXT, committed_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(connection_id, idempotency_key)
);
CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, canonical_name TEXT NOT NULL,
  status TEXT NOT NULL, sensitivity TEXT NOT NULL DEFAULT 'normal',
  confidence TEXT NOT NULL, merged_into TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS entity_aliases (
  id TEXT PRIMARY KEY, entity_id TEXT NOT NULL, alias TEXT NOT NULL,
  normalized TEXT NOT NULL, source_kind TEXT NOT NULL, confidence TEXT NOT NULL,
  created_at TEXT NOT NULL, UNIQUE(entity_id, normalized)
);
CREATE TABLE IF NOT EXISTS relations (
  id TEXT PRIMARY KEY, from_entity_id TEXT NOT NULL, predicate TEXT NOT NULL,
  to_entity_id TEXT NOT NULL, confidence TEXT NOT NULL, valid_from TEXT, valid_to TEXT,
  recorded_at TEXT NOT NULL, evidence_refs_json TEXT NOT NULL, superseded_by TEXT
);
CREATE TABLE IF NOT EXISTS entity_states (
  id TEXT PRIMARY KEY, entity_id TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT NOT NULL,
  confidence TEXT NOT NULL, valid_from TEXT NOT NULL, valid_to TEXT, recorded_at TEXT NOT NULL,
  source_ref TEXT, evidence_refs_json TEXT NOT NULL, superseded_by TEXT
);
CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY, subject_entity_id TEXT, goal_id TEXT, task_id TEXT,
  title TEXT NOT NULL, decision TEXT NOT NULL, rationale TEXT, alternatives_json TEXT NOT NULL,
  decided_by TEXT NOT NULL, decided_at TEXT NOT NULL, status TEXT NOT NULL,
  superseded_by TEXT, evidence_refs_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS commitments (
  id TEXT PRIMARY KEY, entity_id TEXT, counterparty_entity_id TEXT, goal_id TEXT, task_id TEXT,
  description TEXT NOT NULL, due_at TEXT, status TEXT NOT NULL, confidence TEXT NOT NULL,
  source_ref TEXT, evidence_refs_json TEXT NOT NULL, fulfilled_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mentions (
  id TEXT PRIMARY KEY, surface TEXT NOT NULL, normalized TEXT NOT NULL, entity_id TEXT,
  conversation_id TEXT, task_id TEXT, message_id TEXT, resolution TEXT NOT NULL,
  candidates_json TEXT NOT NULL, confidence REAL NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS context_packs (
  id TEXT PRIMARY KEY, scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL,
  goal_id TEXT, task_id TEXT, conversation_id TEXT, hash TEXT NOT NULL,
  budget_tokens INTEGER NOT NULL, used_tokens INTEGER NOT NULL, omitted_json TEXT NOT NULL,
  parent_pack_id TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS context_pack_items (
  pack_id TEXT NOT NULL, ref TEXT NOT NULL, lane TEXT NOT NULL, source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, confidence TEXT NOT NULL,
  source TEXT NOT NULL, valid_until TEXT, reason TEXT NOT NULL, score REAL NOT NULL,
  tokens INTEGER NOT NULL, expandable INTEGER NOT NULL, PRIMARY KEY (pack_id, ref)
);
CREATE TABLE IF NOT EXISTS memory_entities (
  memory_id TEXT NOT NULL, entity_id TEXT NOT NULL, relation TEXT NOT NULL,
  PRIMARY KEY (memory_id, entity_id, relation)
);
CREATE TABLE IF NOT EXISTS task_edges (
  parent_task_id TEXT NOT NULL, child_task_id TEXT NOT NULL, kind TEXT NOT NULL,
  join_policy TEXT NOT NULL, required_count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, PRIMARY KEY (parent_task_id, child_task_id)
);
CREATE TABLE IF NOT EXISTS prepared_actions (
  id TEXT PRIMARY KEY, task_id TEXT, goal_id TEXT, kind TEXT NOT NULL,
  action_digest TEXT NOT NULL, preview_json TEXT NOT NULL, status TEXT NOT NULL,
  expires_at TEXT, evidence_refs_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS thread_subscriptions (
  id TEXT PRIMARY KEY, thread_key TEXT NOT NULL, task_id TEXT NOT NULL, run_id TEXT,
  cursor TEXT, filter_json TEXT NOT NULL, status TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(thread_key, task_id)
);
CREATE TABLE IF NOT EXISTS background_tool_jobs (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, run_id TEXT, tool_name TEXT NOT NULL,
  args_json TEXT NOT NULL, status TEXT NOT NULL, output TEXT NOT NULL DEFAULT '',
  output_ref TEXT, exit_code INTEGER, stop_reason TEXT, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, finished_at TEXT
);
CREATE TABLE IF NOT EXISTS watchdog_events (
  id TEXT PRIMARY KEY, task_id TEXT, run_id TEXT, reason TEXT NOT NULL, detail TEXT NOT NULL,
  action TEXT NOT NULL, evidence_refs_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attention_feedback (
  id TEXT PRIMARY KEY, attention_id TEXT NOT NULL, kind TEXT NOT NULL, action TEXT NOT NULL,
  time_of_day TEXT NOT NULL, channel TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS intake_decisions (
  id TEXT PRIMARY KEY, source_ref TEXT NOT NULL, route TEXT NOT NULL, reason TEXT NOT NULL,
  confidence REAL NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_task_idx ON events(task_id, seq);
CREATE INDEX IF NOT EXISTS runs_task_idx ON runs(task_id, created_at);
CREATE INDEX IF NOT EXISTS approvals_task_idx ON approvals(task_id, status);
CREATE INDEX IF NOT EXISTS artifacts_task_idx ON artifacts(task_id, created_at);
CREATE INDEX IF NOT EXISTS runs_created_idx ON runs(created_at);
CREATE INDEX IF NOT EXISTS runs_status_idx ON runs(status);
CREATE INDEX IF NOT EXISTS approvals_status_idx ON approvals(status, created_at);
CREATE INDEX IF NOT EXISTS effects_status_idx ON effects(status, created_at);
CREATE INDEX IF NOT EXISTS source_items_source_idx ON source_items(source_id, fetched_at);
CREATE INDEX IF NOT EXISTS outbox_drafts_status_idx ON outbox_drafts(status, created_at);
CREATE INDEX IF NOT EXISTS devices_status_idx ON devices(status, updated_at);
CREATE INDEX IF NOT EXISTS pairing_requests_status_idx ON pairing_requests(status, created_at);
CREATE INDEX IF NOT EXISTS desktop_sessions_device_idx ON desktop_sessions(device_id, created_at);
CREATE INDEX IF NOT EXISTS desktop_frames_session_idx ON desktop_frames(session_id, captured_at);
CREATE INDEX IF NOT EXISTS desktop_commands_device_idx ON desktop_commands(device_id, status, created_at);
CREATE INDEX IF NOT EXISTS desktop_commands_session_idx ON desktop_commands(session_id, created_at);
CREATE INDEX IF NOT EXISTS suggestions_status_idx ON suggestions(status, priority, last_seen_at);
CREATE INDEX IF NOT EXISTS suggestions_kind_idx ON suggestions(trigger_kind, last_seen_at);
CREATE INDEX IF NOT EXISTS memories_status_idx ON memories(status, kind, updated_at);
CREATE INDEX IF NOT EXISTS memories_subject_idx ON memories(subject_key, status);
CREATE INDEX IF NOT EXISTS memory_recalls_task_idx ON memory_recalls(task_id, created_at);
CREATE INDEX IF NOT EXISTS context_items_task_idx ON context_items(task_id, seq);
CREATE INDEX IF NOT EXISTS context_items_conversation_idx ON context_items(conversation_id, seq);
CREATE INDEX IF NOT EXISTS context_items_run_idx ON context_items(run_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS context_items_executor_event_idx ON context_items(run_id, executor_event_id) WHERE executor_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS handoffs_task_idx ON handoffs(task_id, created_at);
CREATE INDEX IF NOT EXISTS handoffs_generation_idx ON handoffs(task_id, generation);
CREATE INDEX IF NOT EXISTS delegation_jobs_parent_idx ON delegation_jobs(parent_task_id, created_at);
CREATE INDEX IF NOT EXISTS delegation_jobs_status_idx ON delegation_jobs(status, target_executor, created_at);
CREATE INDEX IF NOT EXISTS delegation_jobs_child_idx ON delegation_jobs(child_task_id);
CREATE INDEX IF NOT EXISTS channel_deliveries_thread_idx ON channel_deliveries(channel, thread_key, created_at);
CREATE INDEX IF NOT EXISTS channel_deliveries_status_idx ON channel_deliveries(status, updated_at);
CREATE INDEX IF NOT EXISTS memory_forget_receipts_memory_idx ON memory_forget_receipts(memory_id, created_at);
CREATE INDEX IF NOT EXISTS method_candidates_status_idx ON method_candidates(status, updated_at);
CREATE INDEX IF NOT EXISTS method_evaluations_method_idx ON method_evaluations(method_id, created_at);
CREATE INDEX IF NOT EXISTS method_trials_method_idx ON method_trials(method_id, created_at);
CREATE INDEX IF NOT EXISTS method_applications_task_idx ON method_applications(task_id, created_at);
CREATE INDEX IF NOT EXISTS method_applications_method_idx ON method_applications(method_id, method_version, created_at);
CREATE INDEX IF NOT EXISTS sync_conflicts_status_idx ON sync_conflicts(status, created_at);
CREATE INDEX IF NOT EXISTS task_leases_expiry_idx ON task_leases(expires_at);
CREATE INDEX IF NOT EXISTS chat_messages_conversation_idx ON chat_messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS task_proposals_conversation_idx ON task_proposals(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS task_proposals_status_idx ON task_proposals(status, expires_at);
CREATE INDEX IF NOT EXISTS task_follow_ups_task_idx ON task_follow_ups(task_id, created_at);
CREATE INDEX IF NOT EXISTS task_follow_ups_status_idx ON task_follow_ups(task_id, status, created_at);
CREATE INDEX IF NOT EXISTS run_checkpoints_run_idx ON run_checkpoints(run_id, seq);
CREATE INDEX IF NOT EXISTS run_operations_run_phase_idx ON run_operations(run_id, phase, started_at);
CREATE INDEX IF NOT EXISTS scheduled_jobs_due_idx ON scheduled_jobs(enabled, next_run_at);
CREATE INDEX IF NOT EXISTS scheduled_job_runs_schedule_idx ON scheduled_job_runs(schedule_id, scheduled_for);
CREATE INDEX IF NOT EXISTS connection_sessions_status_idx ON connection_sessions(status, updated_at);
CREATE INDEX IF NOT EXISTS connection_outbox_connection_idx ON connection_outbox(connection_id, generation, status, created_at);
CREATE INDEX IF NOT EXISTS entities_kind_name_idx ON entities(kind, canonical_name);
CREATE INDEX IF NOT EXISTS aliases_normalized_idx ON entity_aliases(normalized);
CREATE INDEX IF NOT EXISTS relations_from_idx ON relations(from_entity_id, predicate);
CREATE INDEX IF NOT EXISTS relations_to_idx ON relations(to_entity_id, predicate);
CREATE INDEX IF NOT EXISTS states_entity_key_idx ON entity_states(entity_id, key, valid_to);
CREATE INDEX IF NOT EXISTS commitments_status_due_idx ON commitments(status, due_at);
CREATE INDEX IF NOT EXISTS mentions_surface_idx ON mentions(normalized);
CREATE INDEX IF NOT EXISTS packs_scope_idx ON context_packs(scope_kind, scope_id, created_at);
CREATE INDEX IF NOT EXISTS context_pack_items_source_idx ON context_pack_items(source_kind, source_id);
CREATE INDEX IF NOT EXISTS task_edges_child_idx ON task_edges(child_task_id, parent_task_id);
CREATE INDEX IF NOT EXISTS prepared_actions_status_idx ON prepared_actions(status, expires_at);
CREATE INDEX IF NOT EXISTS thread_subscriptions_thread_idx ON thread_subscriptions(thread_key, status);
CREATE INDEX IF NOT EXISTS background_tool_jobs_status_idx ON background_tool_jobs(status, updated_at);
CREATE INDEX IF NOT EXISTS watchdog_events_created_idx ON watchdog_events(created_at);
CREATE INDEX IF NOT EXISTS attention_feedback_kind_idx ON attention_feedback(kind, time_of_day, created_at);

CREATE TABLE IF NOT EXISTS context_nodes (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  parent_id TEXT,
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  project_id TEXT,
  mime_type TEXT,
  size_bytes INTEGER,
  content_hash TEXT,
  status TEXT NOT NULL DEFAULT 'ready',
  sensitivity TEXT NOT NULL DEFAULT 'normal',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  trashed_at TEXT
);
CREATE INDEX IF NOT EXISTS context_nodes_parent_idx ON context_nodes(parent_id, title);
CREATE INDEX IF NOT EXISTS context_nodes_path_idx ON context_nodes(path);
CREATE INDEX IF NOT EXISTS context_nodes_kind_idx ON context_nodes(kind, updated_at);
CREATE INDEX IF NOT EXISTS context_nodes_project_idx ON context_nodes(project_id, updated_at);
CREATE INDEX IF NOT EXISTS context_nodes_ref_idx ON context_nodes(kind, ref_id);

CREATE TABLE IF NOT EXISTS context_documents (
  node_id TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  extractor TEXT NOT NULL,
  language TEXT,
  char_count INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS context_chunks (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  text TEXT NOT NULL,
  start_offset INTEGER,
  end_offset INTEGER,
  token_count INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  embedding BLOB,
  embedding_model TEXT,
  embedding_version TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(node_id, ordinal)
);
CREATE INDEX IF NOT EXISTS context_chunks_node_idx ON context_chunks(node_id, ordinal);
CREATE INDEX IF NOT EXISTS context_chunks_hash_idx ON context_chunks(content_hash);

CREATE VIRTUAL TABLE IF NOT EXISTS context_chunks_fts USING fts5(
  text,
  node_id UNINDEXED,
  chunk_id UNINDEXED,
  tokenize = 'trigram'
);

CREATE TABLE IF NOT EXISTS context_summaries (
  node_id TEXT NOT NULL,
  level INTEGER NOT NULL,
  content TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  model TEXT,
  token_count INTEGER NOT NULL,
  stale INTEGER NOT NULL DEFAULT 0,
  generated_at TEXT NOT NULL,
  PRIMARY KEY (node_id, level)
);
CREATE INDEX IF NOT EXISTS context_summaries_stale_idx ON context_summaries(stale, generated_at);

CREATE TABLE IF NOT EXISTS library_roots (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  project_id TEXT,
  recursive INTEGER NOT NULL DEFAULT 1,
  include_globs_json TEXT NOT NULL DEFAULT '[]',
  exclude_globs_json TEXT NOT NULL DEFAULT '[]',
  last_scan_at TEXT,
  status TEXT NOT NULL DEFAULT 'ready',
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS library_trash (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  path TEXT NOT NULL,
  snapshot_json TEXT,
  deleted_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  restored_at TEXT
);
CREATE INDEX IF NOT EXISTS library_trash_expiry_idx ON library_trash(restored_at, expires_at);

CREATE TABLE IF NOT EXISTS library_hidden (
  ref TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT,
  hidden_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS library_hidden_path_idx ON library_hidden(path);

CREATE TABLE IF NOT EXISTS library_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(kind, ref)
);
CREATE INDEX IF NOT EXISTS library_jobs_status_idx ON library_jobs(status, next_attempt_at);

CREATE TABLE IF NOT EXISTS library_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  semantic_enabled INTEGER NOT NULL DEFAULT 1,
  model_id TEXT NOT NULL DEFAULT 'Xenova/bge-small-zh-v1.5',
  model_version TEXT NOT NULL DEFAULT 'v1',
  daily_summary_tokens INTEGER NOT NULL DEFAULT 200000,
  summary_tokens_used_today INTEGER NOT NULL DEFAULT 0,
  summary_usage_date TEXT NOT NULL DEFAULT '',
  max_file_bytes INTEGER NOT NULL DEFAULT 2097152,
  max_chunks_per_node INTEGER NOT NULL DEFAULT 500,
  include_globs_json TEXT NOT NULL DEFAULT '[]',
  exclude_globs_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS approval_grants (
  id TEXT PRIMARY KEY,
  service TEXT NOT NULL,
  action TEXT NOT NULL,
  scope_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS approval_grants_service_action_idx
  ON approval_grants(service, action, scope_json) WHERE revoked_at IS NULL;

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
  ON plugin_secrets(generation_id, namespace);
CREATE TABLE IF NOT EXISTS plugin_change_plans (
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
  id TEXT PRIMARY KEY,
  plugin_id TEXT NOT NULL,
  generation_id TEXT NOT NULL,
  trigger_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  config_json TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  next_run_at TEXT,
  last_fired_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(plugin_id, trigger_id)
);
CREATE INDEX IF NOT EXISTS plugin_triggers_due_idx ON plugin_triggers(enabled, next_run_at);
CREATE INDEX IF NOT EXISTS plugin_triggers_generation_idx ON plugin_triggers(generation_id, plugin_id);

CREATE TABLE IF NOT EXISTS plugin_workflow_runs (
  id TEXT PRIMARY KEY,
  plugin_id TEXT NOT NULL,
  generation_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  trigger_id TEXT NOT NULL,
  input_json TEXT NOT NULL,
  status TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  idempotency_key TEXT NOT NULL UNIQUE,
  task_id TEXT,
  output_json TEXT,
  error TEXT,
  started_at TEXT,
  settled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS plugin_workflow_runs_status_idx ON plugin_workflow_runs(status, created_at);
CREATE INDEX IF NOT EXISTS plugin_workflow_runs_generation_idx ON plugin_workflow_runs(generation_id, status);

CREATE TABLE IF NOT EXISTS plugin_workflow_step_runs (
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  status TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  output_json TEXT,
  error TEXT,
  started_at TEXT,
  settled_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(run_id, step_id)
);
CREATE INDEX IF NOT EXISTS plugin_workflow_step_runs_status_idx ON plugin_workflow_step_runs(run_id, status);
`;
