# Hearth OS 安全策略

Hearth OS is a local-first, single-user agent OS. Security boundaries are part of
the product contract, not an optional hardening step.

## Default posture

- New tasks resolve to `profile=workspace`, `approvalMode=workspace`,
  `fullAccess=false`, task-scoped read/write roots, and `networkMode=deny` when
  no hosts are allowed.
- `approvalMode=full` only removes routine prompts. It never changes the
  permission profile or grants full-disk/network access.

| Profile | File capability | Default network ceiling |
| --- | --- | --- |
| `read-only` | Read scoped roots, no writes | deny |
| `workspace` | Read/write scoped task roots | deny or host allowlist |
| `trusted` | Full-disk read/write | deny or host allowlist |
| `danger` | Full-disk read/write | open unless explicitly narrowed |

- `fullAccess=true` cannot elevate `read-only` or `workspace`. Only an explicit
  `trusted` or `danger` profile grants full-disk mode.
- Tasks with an explicit stored profile keep that frozen snapshot. Older records
  without a profile use `workspace`, except snapshots that carry both legacy
  `fullAccess=true` and `approvalMode=full`, which remain compatible as `danger`.
- Goal rounds, schedules, delegation and onboarding inherit or compute a task
  profile. The scheduler and native executor no longer fall back to `danger`.

## What still constrains a run

- `command-policy.ts` rejects destructive shell patterns before spawn.
- `action-policy.ts` and the evidence policy engine can still deny a concrete
  action; a denial is final and never turns into an approval prompt.
- `authorizeNativeTool` / `authorizeDshTool` keep the policy decision point and
  the explicit deny rules. The interactive approval queue is only used by
  background tool jobs and external effects.
- Network access follows the frozen profile and task allowlist. `danger` opens
  the network by default; lower profiles reject `open` requests. Provider keys
  are stored encrypted and redacted from logs, task evidence and fixture output.
  CI never receives real provider keys.
- `capture_screen`, browser snapshots and PDF render results may contain private
  data. They are stored as content-addressed blobs under the local data dir and
  are only served through task-scoped routes.

## Known limits

- There is no kernel-enforced sandbox around the Hearth host process on every
  execution path. Profiles constrain file and network access made through
  Hearth tools; a deliberately bypassing same-user process is outside that
  boundary. Run Hearth only on machines and repositories you are willing to
  expose to the agent.
- Command policy and action policy are cooperative checks inside Hearth; they do
  not confine a process that deliberately bypasses the tool layer.
- Codex maps `read-only`, `workspace`, and `trusted`/`danger` to
  `read-only`, `workspace-write`, and `danger-full-access` respectively. Its
  network flag is also gated by the task network mode and allowlist. Direct Codex
  SDK calls default to `workspace-write` with network disabled.
- DeepSeek Harness receives the same three executor-side permission modes and
  forced `read-only` during planning. The current SDK exposes no separate network
  flag, so network policy remains a Hearth-side tool boundary.

## Reporting

This is a personal open-source project without a bug bounty. Report a suspected
vulnerability privately to the maintainer listed in `package.json` or open a
minimal GitHub security advisory. Do not include secrets, private screenshots or
customer data in a public issue.
