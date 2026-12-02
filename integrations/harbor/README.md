# Harbor 与 Terminal-Bench 接入说明

`hearth_agent.py` implements Harbor 0.27's `BaseInstalledAgent` contract. Harbor
owns the outer task container. The adapter uploads a self-contained Node bundle
and runs Hearth with its nested sandbox disabled.

## Runtime contract

- Input: Harbor's task instruction and the task environment workdir.
- Agent: `node /installed-agent/hearth-run-agent.mjs --benchmark --sandbox outer-container`.
- Credentials: passed only in Harbor's scoped exec environment.
- Output: `/logs/agent/hearth-result.json` with schema
  `hearth-bench-agent-result/1`, plus operation and process logs.
- Context: input, cached-input, and output tokens are copied to
  `AgentContext`; status, turns, tool calls, variant, sandbox, and compaction
  count are retained in context metadata.
- Exit codes: `0` completed, `1` Hearth returned a non-completed status, `2`
  invocation or process failure. Nonzero runs still write a structured result
  when the process reaches Hearth's exception handler.

## Build and test

```powershell
npm run bench:build
npm run bench:harbor-test
```

The test command locates the Harbor Python environment in sibling
`hearth-eval/.hearth/harbor-venv` or uses `HARBOR_PYTHON`.

`dist/hearth_agent.py` and `dist/hearth-run-agent.mjs` are generated. Edit the
sources under `integrations/harbor/` and `scripts/bench/run-agent.ts`.

## Harbor invocation

```powershell
harbor run `
  --path <task-or-dataset> `
  --agent <absolute-path-to-dist/hearth_agent.py>:HearthAgent `
  --model "openai/<model>" `
  --base-url "<OpenAI-compatible-endpoint>" `
  --api-key-name HEARTH_MODEL_API_KEY `
  --api-format openai_chat_completions
```

Set the selected key in the host environment before invoking Harbor. Never put
the key in a task image, rendered template, command line, or repository file.

`install-hearth.sh.j2` contains only the optional image-level Node bootstrap.
The adapter uploads the agent bundle on every setup, so the image does not need
a Hearth checkout or model credentials.
