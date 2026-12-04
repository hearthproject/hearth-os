# Hearth OS 安全策略

Hearth OS is a local-first, single-user agent OS. Security boundaries are part of
the product contract, not an optional hardening step.

## Default posture

- Every task resolves to the `danger` / full-access mode: `approvalMode=full`,
  `networkMode=open`, no OS-level sandbox and no per-action prompt.
- There is no default permission profile and no elevation path. Legacy
  `read-only` / `workspace` / `trusted` values on stored records remain readable
  but are ignored at runtime.
- The scheduler and native executor always report full permission; no task can be
  created in a narrower mode.

## What still constrains a run

- `command-policy.ts` rejects destructive shell patterns before spawn.
- `action-policy.ts` and the evidence policy engine can still deny a concrete
  action; a denial is final and never turns into an approval prompt.
- `authorizeNativeTool` / `authorizeDshTool` keep the policy decision point and
  the explicit deny rules. The interactive approval queue is only used by
  background tool jobs and external effects.
- Network access is open by design; provider keys are stored encrypted and
  redacted from logs, task evidence and fixture output. CI never receives real
  provider keys.
- `capture_screen`, browser snapshots and PDF render results may contain private
  data. They are stored as content-addressed blobs under the local data dir and
  are only served through task-scoped routes.

## Known limits

- There is no kernel-enforced sandbox on any platform. A task process can read,
  write and connect anywhere the current user can. Run Hearth only on machines
  and repositories you are willing to expose to the agent.
- Command policy and action policy are cooperative checks inside Hearth; they do
  not confine a process that deliberately bypasses the tool layer.
- Codex and DeepSeek Harness keep their own executor-side sandbox flags. Hearth
  passes the resolved mode through, but does not enforce it.

## Reporting

This is a personal open-source project without a bug bounty. Report a suspected
vulnerability privately to the maintainer listed in `package.json` or open a
minimal GitHub security advisory. Do not include secrets, private screenshots or
customer data in a public issue.
