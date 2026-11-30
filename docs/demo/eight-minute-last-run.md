# Eight-minute demo - last run

Generated: 2026-11-30T10:45:52.056Z
Result: PASS
Wall clock: 31.3s

| Step | Command | Result | Duration |
| --- | --- | --- | --- |
| 1 fixture bench | `npm run bench:fixture` | pass | 3.5s |
| 2 crash/recovery matrix | `npm run test:longrun` | pass | 17.0s |
| 3 ledger + cassette | `npx vitest run packages/agent-runtime/src/operations/runtime-operations.test.ts packages/agent-runtime/src/harness/cassette.test.ts` | pass | 5.8s |
| 4 real kill -9 recovery | `npm run demo:crash` | pass | 2.3s |
| 5 eval catalog | `npx tsx packages/eval-cli/src/index.ts validate --repo . --json` | pass | 2.8s |

This demo uses fixtures, one real SIGKILL recovery, and deterministic crash injection. It does not call a model and does not produce a benchmark score.
