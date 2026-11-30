---
title: 'Documentation Map'
description: 'Hearth documentation structure, recommended reading order, maintenance rules, and publication boundaries.'
outline: [2]
---

# Documentation Map

<p class="lead">All official documentation lives only in `docs/`, and the repository and the live site use the same content. Chinese is the default path; English mirrors the same structure. When you cannot find a category of information, start here to decide which section to read.</p>

## Site structure

| Area | Content | Entry |
|---|---|---|
| Design | Chinese canonical: 1 overall design plus 33 parallel module designs in three groups; this English mirror covers 16 modules | [Overall design](/en/design/) |
| Architecture | 18 code-level notes on assembly, scheduling, runtime ledger, host lifecycle, sandbox, executors, storage, web, and channels (Chinese only) | [Architecture](/architecture/) |
| Delivery | Six phases, 24 sub-stages, current status, the 2026-11 acceptance report, and the 0.9.0 release note | [Delivery route](/en/delivery/) |
| Evidence | Wave 0–9 capability matrix with code locations, evidence levels, and known limits (Chinese only) | [Capability matrix](/evidence/capability-matrix) |
| Evaluation and results | Native 30-case baseline, final report, Wave 0 baseline, reproduction, and scoring boundaries; the console lives in the separate `hearth-eval` repository | [Evaluation and Results](/en/evaluation/) |
| Operations | OpenTelemetry, Prometheus, workers/leases, tenant quotas, and capacity (Chinese only) | [Observability](/ops/observability) |
| Releases | 0.9.0 release note, artifacts, and install acceptance (Chinese only) | [0.9.0](/releases/0.9.0) |
| Development log | Day01–Day08 entries with commits, diffstats, and boundaries | [Day08](/en/log/day-08) |
| Appendix | Engineering, risks, decisions, build-vs-integrate, glossary, checklists, ADRs, and maintenance material | [Appendix](/en/reference/) |
| Site entry | Home page and language switch | [Home](/en/) |

The Chinese site carries 33 design modules: entrances and experience, tasks and durable execution, plan mode, goal mode, control and authority, executors and routing, native agent runtime, single/team agent modes, executor-native team modes, Team v2 merge contract, Windows native sandbox, coding harness, projects and workspaces, delegation/handoff and sandboxing, approvals and external effects, runtime and safety, storage and context architecture, store boundaries and migration, personal context, memory, tool and memory runtime, library and retrieval, browser automation, evaluation and cost, observability, context compaction, conversation context, plan and task tracking, multimodal content, operations, Windows desktop, desktop compression, and agent reference patterns. They are parallel reads, not organized by code directory.

A first pass can follow "why it exists → what exists now → what is still missing → how it is built":

1. Read the [overall design](/en/design/) for product positioning, task flow, technology choices, and module boundaries;
2. Read the available English modules as needed, in any order; the Chinese design index lists all 33;
3. Check the [current delivery status](/en/delivery/status) for the 0.9.0 capability set and open items, then the [delivery route](/en/delivery/) for phase history;
4. Read the [capability matrix](/evidence/capability-matrix) for evidence levels and known limits;
5. Read [Evaluation and Results](/en/evaluation/) for the native 30-case experiment IDs, scores, and untested-final-commit boundary;
6. Before continuing development, read [Engineering](/en/reference/engineering), [Key decisions](/en/reference/decisions), [Risks and stop conditions](/en/reference/risks), the ADRs, and the [Day08 development log](/en/log/day-08).

To judge quickly whether the project is worth a longer read, start with "Product positioning and goals" in the overall design and the phase overview in the delivery route. Read the engineering constraints and default checklists before implementing.

## Maintenance and publication rules

1. Change the Chinese page first, confirm that conclusions, boundaries, and links are accurate, then update the English mirror in the same commit.
2. After changing the design or delivery route, check the appendix, navigation, sidebar, home page, and language switch for consistency.
3. The design section must not contain code paths, internal class names, or implementation examples; keep engineering constraints in the appendix.
4. When removing an old page, take it offline directly without redirects or duplicated bodies; search the whole site for the old path to avoid dead links.
5. Run `npm run docs:build`, then check internal links, mobile width, search, and dark mode.
6. Do not use "should" or "later" to hide an undecided point; mark unverified content as an assumption or leave it blank.

The documentation records implemented code loops, acceptance evidence that exists, and boundaries that are still unverified. Phases 2–6 have runnable code and automated tests, but they are not described as complete without real accounts, real devices, or long-running operation. The development log records each day's work and commits and does not pretend to be a product release note; formal version numbers and release notes appear only after an installable build exists.

The live site must match the build output of `docs/` in the repository. After each publication, check that old addresses are offline, bilingual pages are reachable, and sidebar and home entries point to the correct structure.
