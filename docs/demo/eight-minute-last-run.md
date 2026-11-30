# Eight-minute demo - last run

Generated: 2026-11-30T09:43:59.255Z
Result: PASS
Wall clock: 19.5s

| Step | Command | Result | Duration |
| --- | --- | --- | --- |
| 1 fixture bench | `npm run bench:fixture` | pass | 3.4s |
| 2 crash/recovery matrix | `npm run test:longrun` | pass | 7.3s |
| 3 ledger + cassette | `npx vitest run packages/agent-runtime/src/operations/runtime-operations.test.ts packages/agent-runtime/src/harness/cassette.test.ts` | pass | 5.7s |
| 4 eval catalog | `npx tsx packages/eval-cli/src/index.ts validate --repo . --json` | pass | 3.1s |

This demo uses fixtures and deterministic crash injection. It does not call a model and does not produce a benchmark score.
