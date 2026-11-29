# terminal-mini fixture

Three synthetic tasks that exercise the full runtime without a model:

| Task | Input | Expected outcome |
| --- | --- | --- |
| `pass` | Correct `sum.js`, failing test would catch regressions | Agent verifies and the test exits 0 |
| `fail` | Buggy `sum.js` | Test exits 1; report classifies `test_failure` |
| `timeout` | Slow verifier command | Verifier is killed at 1s; report classifies `test_timeout` |

Run:

```bash
npm run bench:fixture
```

The report is written to `bench/reports/terminal-mini.json` with
`provenance: "synthetic_fixture"`. Numbers from this report are harness
plumbing checks, not model quality. Never quote them as a benchmark score.
