# Long-run harness acceptance matrix (2026-11-30)

Offline matrix using the deterministic fake model. No API key, network or real provider is used.

- Cases: **18/18 passed**
- Max estimated context peak: **658 tokens**
- Simulated recoveries: **3**
- Compactions observed: **10**

| Case | Result | Duration | Notes |
|---|---|---|---|
| 500 turns | PASS | 1903ms | tokenPeak: 658; checkpoints: 1244 |
| two restarts | PASS | 35ms | recoveries: 2; tokenPeak: 351 |
| checkpoint disk failure | PASS | 8ms | failures: 1 |
| 429 and 5xx retry | PASS | 70ms | retries: 5; recoveries: 1 |
| length continuation | PASS | 13ms | retries: 3; failures: 1 |
| 20MB tool output | PASS | 73ms | artifactBytes: 20971520 |
| 100 tools | PASS | 16ms | exposed: 1; matched: 3 |
| goal 20 turns | PASS | 104ms | turns: 20; tokenPeak: 523 |
| goal verifier | PASS | 20ms | rejected: 1 |
| subagent stall and resume | PASS | 16ms | stalls: 1; resumes: 1 |
| active work finish gate | PASS | 11ms | gated: 1 |
| 20 compactions | PASS | 106ms | compactions: 10 |
| crash: after-prepare | PASS | 61ms | crashPoint: after-prepare; executions: 3 |
| crash: after-dispatch | PASS | 35ms | crashPoint: after-dispatch; executions: 0 |
| crash: mid-tool | PASS | 59ms | crashPoint: mid-tool; executions: 3 |
| crash: after-settle | PASS | 52ms | crashPoint: after-settle; executions: 3 |
| crash: after-checkpoint | PASS | 64ms | crashPoint: after-checkpoint; executions: 3 |
| crash: after-cleanup | PASS | 59ms | crashPoint: after-cleanup; executions: 0 |

## Environment

- Runtime: `packages/agent-runtime` with the deterministic fake model.
- Command: `npm run test:longrun`.
- Scope: checkpoint survival, restarts, provider errors, truncation, large output, tool catalog, goals, verifier, subagent stalls and active-work finish gate.
