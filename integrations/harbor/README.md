# Harbor / Terminal-Bench adapter

`hearth_agent.py` translates a Harbor task into `scripts/bench/run-agent.ts` and
validates the `hearth-bench-agent-result/1` JSON contract. Harbor still owns
container creation, task timing, and verifier execution.

## Contract

- Input: one raw instruction file, one workspace, one output directory.
- Command: `run-agent.ts --benchmark --sandbox docker --goal-file ... --json-out ...`.
- Exit codes: `0` completed, `1` agent did not finish, `2` adapter/invocation error.
- The adapter rejects an unexpected `schemaVersion` or `status` instead of
  silently recording a score.

## Build and test

```bash
node scripts/build-bench.mjs
python -m unittest integrations.harbor.test_hearth_agent -v
```

`dist/hearth_agent.py` is the generated single-file copy. Do not edit it by
hand.

## Install template

`install-hearth.sh.j2` is a Jinja template for a Harbor image. It installs Node,
checks out the requested `hearth_ref`, runs `npm ci`, and exposes
`hearth-bench-agent`. It requires a model endpoint/key at render time.

## No-execution policy

The adapter is covered by a fixture test, not by a real Harbor run. A real
Terminal-Bench score requires Docker, the Harbor dataset, and a real model endpoint;
none of those are exercised by the default test suite.
