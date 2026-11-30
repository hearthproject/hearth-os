---
title: "Current Delivery Status"
description: "Code, automated tests, builds, and deliberately unfinished work as of 2026-11-30."
outline: [2, 3]
---

# Current Delivery Status

Checked on 2026-11-30 against `main`, target version `0.9.0` (pre-release). This page records only what current code and local runs can prove; a page existing is not a closed loop, and an old plan is not current status.

> Phase 2–6 pages are historical plans; parts of them are superseded by the current scope. Use this page for current facts. The Chinese page is canonical and includes the full 2026-11 acceptance report.
>
> Goal mode returned in 0.4.0 and plan mode in 0.5.0; 0.7–0.9 added desktop drag-and-drop and multi-tab preview, WeChat IM text entry, single/team agent modes, and executor-native teams. This instance removes budget, round, time, tool-call, artifact, and permission ceilings. See [Plan Mode](/en/design/plans), [Goal Mode](/en/design/goals), and the Chinese [executor-native team modes](/design/executor-team-modes).

## What changed in this version

- **Harness capabilities:** evidence contract and artifact provenance, runtime cassette replay and checkpoint fork, a shared production/eval verifier, policy as code, real USD cost with quality-aware downgrade, and the harness/context policy lab.
- **Tools and retrieval:** metadata for 31 built-in tools, argument repair and schema coercion, CJK-aware token estimation, Anthropic/OpenAI prompt cache, BM25-lite tool search with `tool.selection` events, HNSW library index, and hybrid memory recall (RRF + decay + conflict checks).
- **Plans, goals, teams:** read-only plan mode with explicit approval, goal mode with an anchor task and independent verifier, and a session-level single/team switch where Native is orchestrated by Hearth, Codex uses native multi-agent, and DSH uses its native team; insufficient capability degrades explicitly with a reason.
- **Structural cleanup:** Wave 8 split `app`, `scheduler`, `eventlog`, `core`, `agent-runtime`, and `ChatPage` into domain modules; the file-size debt list is empty and every core file is under 1500 lines; knip is clean.
- **Single source of truth:** messages, settlements, checkpoints, and run boundaries go to SQLite `events` (schema v45); checkpoint files are materialized views rebuilt from `event_seq`.
- **Host lifecycle:** `HostKernel` owns the single data-directory lease and advances through `lease → store → operations → runs → tasks → background → ready`. `/api/ready` returns 503 and write routes return `HOST_NOT_READY` until recovery completes.
- **Windows native sandbox:** `hearth-native.exe` uses an AppContainer package SID, workspace/temp ACLs, a kill-on-close Job Object, and a parent watchdog. Network is `deny | open`; declared host allowlists or a missing helper fail closed.
- **PTY and background processes:** `shell` supports `pty: true` with `cols` / `rows`; `shell_input` and `shell_resize` operate the ConPTY session. Sessions are recorded in `background_processes`; restart kills matching process trees and marks reused PIDs `lost`.
- **Evidence and release:** evidence lands in `evidence.sqlite` plus content-addressed blobs; every terminal run writes `run-evidence.json`; `npm run data:export` emits redacted SFT/DPO JSONL; the 0.9.0 installer and portable zip are built, with silent-install acceptance in [install acceptance](/releases/install-acceptance).
- **UI and entry points:** task list, task detail, and the "Needs you" inbox are gone; runs render inline in chat; primary navigation is Chat and Library, handoff lives in the Library header, and Mail/Schedules/Connections sit under More. WeChat IM accepts text and transcribed voice only.

## Automated verification

| Item | Command | Result |
|---|---|---|
| Version consistency | `npm run version:check` | 0.9.0 across 7 workspaces, Cargo, Tauri, and the lockfile |
| Typecheck | `npm run typecheck` | 0 errors |
| Unit/integration | `npm test` | 195 files (194 passed, 1 skipped), 1428 cases (1411 passed, 17 skipped); one vitest worker RPC timeout flake, no case failure |
| Long-run matrix | `npm run test:longrun` | last recorded 18/18 (not re-run for this page) |
| Web build | `npm run build` | Passed (entry JS 559.94 kB / CSS 225.25 kB) |
| Docs build | `npm run docs:build` | Passed |
| Offline first run | `npm run first:run -- --fake` | last recorded pass (script and task chain only; not a real model) |
| 0.9.0 installer | `npm run release:build` | `release/0.9.0`: installer 30.3 MiB, portable zip 46.6 MiB; 11-30 rebuild 36.7 MiB, `/S` silent install exit 0 |
| Windows sandbox | `npm run test:sandbox` | last recorded 12 real tests: escape write, read-only, junction escape, secret filtering, network deny, PTY, and Job close |

> Real process tests (worktrees, subagents, sandbox) are slow on Windows; Vitest uses a 20-second test timeout and 30-second hook timeout. Rows marked "last recorded" were not re-run for this page. The 0.2.0 and 0.3.x snapshots remain historical records in the Chinese acceptance report.

## Still deliberately open

- **Real-model benchmark is not run:** every benchmark number comes from synthetic fixtures or a fake model and is marked `real_run_pending`.
- **Updater signing is not shipped:** no private key, public key, or update endpoint; the 0.9.0 installer has no updater artifacts.
- **No Windows Authenticode:** the installer may trigger SmartScreen.
- **Clean-machine install/uninstall is unverified:** the installer was silently installed and version-checked on the development machine, not on a clean Windows user environment, upgrade path, or enterprise policy.
- **Real-model first run is unverified:** it still depends on local model configuration and provider permissions; without a working key only `first:run --fake` is available.
- **No everyday Chrome extension bridge:** the product uses a dedicated Chrome profile; sites must be logged in there. Chrome 136+ blocks remote debugging on the default profile.
- **Real accounts are unverified:** Feishu tenants other than the WeChat iLink path, SMTP/IMAP accounts (mail is removed), and desktop devices have code and local tests only.
- **No weeks-long crash-recovery drill:** 18 crash points are covered by automation, not by real power loss, blue screens, or forced kills over time.
- **Cleanup coverage is partial:** registered shell processes are really terminated; resources without a cleanup handler (subagents, worktrees, browser sessions) are recorded as `failed` with a reason.
- **Cross-machine workers are not deployed:** the registry is in-process memory; the HTTP remote client is implemented and tested, but there is no cross-machine deployment record.

## Moved out of scope

- Task list, task detail, and the "Needs you" inbox;
- task templates;
- mail (SMTP/IMAP/local outbox) as a product capability;
- proactive service, attention budgets, standing intents, and suggestion clusters;
- method learning bound to tasks;
- multi-device sync, remote nodes, and an executor plugin marketplace.

Reintroducing these requires separate design and acceptance; old documents do not make them available.
