# Hearth OS 安全策略

Hearth OS is a local-first, single-user agent OS. Security boundaries are part of
the product contract, not an optional hardening step.

## Default posture

- Every task resolves to the `danger` / full-access mode: `danger-full-access`,
  `approvalMode=full`, `networkMode=open`, no sandbox and no per-action approval.
- There is no default permission profile and no elevation path. Legacy
  `read-only` / `workspace` / `trusted` values on stored records remain readable
  but are ignored at runtime.
- The scheduler and native executor always report full permission; no task can be
  created in a narrower mode.
- Sandbox backends still exist for internal read-only contexts (planning,
  read-only subagents, Codex plan mode). They are not applied to top-level
  task execution.

## Sandbox matrix

| Platform | Backend | Network | Status |
| --- | --- | --- | --- |
| Windows | AppContainer + helper process | deny by default; allowlist via broker | implemented, tested on Windows |
| Linux | Docker: read-only rootfs, workspace bind, tmpfs, pids/memory/cpus limits | `none` by default or internal bridge + egress proxy | implemented, real Docker not exercised in this environment |
| macOS | no kernel sandbox backend | fail-closed | requires explicit break-glass |

Docker images are pinned by digest when configured. Containers are ephemeral and
never reuse state outside the workspace bind.

## Network and secrets

- Task execution has network `open`. Sandboxed read-only contexts deny network by
  default; `allowlist` goes through the cooperative egress proxy and writes a
  `sandbox.audit` event for every allowed/denied host.
- The egress proxy is not a kernel firewall; a process with raw sockets can
  bypass it. Use Docker `--network none` for untrusted code.
- Provider keys are stored encrypted and redacted from logs, task evidence and
  fixture output. CI never receives real provider keys.
- `capture_screen`, browser snapshots and PDF render results may contain private
  data. They are stored as content-addressed blobs under the local data dir and
  are only served through task-scoped routes.

## Reporting

This is a personal open-source project without a bug bounty. Report a suspected
vulnerability privately to the maintainer listed in `package.json` or open a
minimal GitHub security advisory. Do not include secrets, private screenshots or
customer data in a public issue.

## Known limits

- macOS has no native backend; break-glass is explicit and audited.
- The egress proxy is cooperative, not kernel-enforced.
- Windows AppContainer coverage is verified by the native sandbox suite; Linux
  Docker conformance is unit-tested and gated behind `HEARTH_TEST_DOCKER=1`.
