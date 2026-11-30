# Real kill -9 recovery - last run

Generated: 2026-11-30T10:45:49.243Z
Result: PASS
Workspace: `D:\Temp\hearth-kill9-NYecJz`

- Kill signal: SIGKILL
- Child exit: null
- Ledger phase before: dispatched
- Ledger phase after: unknown
- Rerun executed the tool: 0
- Effect sha256 unchanged: true

| Check | Result | Detail |
| --- | --- | --- |
| child reached T1 and wrote the effect | PASS | dispatched.marker observed |
| process was killed before T2 | PASS | exit=null signal=SIGKILL |
| ledger survived the kill | PASS | phase=dispatched |
| outcome is not settled after the kill | PASS | phase=dispatched |
| dispatched operation is marked unknown | PASS | phase=unknown |
| rerun did not execute the tool | PASS | executions=0 |
| effect was not duplicated | PASS | sha256 2c8b08da5ce6... |

The child process is a real Node process terminated with SIGKILL. The rerun is a real runtime replay guard, not a mock.
