from __future__ import annotations

import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
from hearth_agent import AdapterError, HearthAgent, RESULT_FILENAME  # noqa: E402

from harbor.models.agent.context import AgentContext


def result(status: str = "completed") -> dict:
    return {
        "schemaVersion": "hearth-bench-agent-result/1",
        "benchmark": True,
        "status": status,
        "summary": "ok",
        "turns": 3,
        "toolCalls": 2,
        "usage": {
            "inputTokens": 10,
            "cachedInputTokens": 4,
            "outputTokens": 5,
            "reasoningOutputTokens": 1,
        },
        "outputs": ["answer.txt"],
        "metrics": {"compactions": 1, "contextPeaks": [8], "contextSource": "provider", "modelId": "m"},
        "model": "test-model",
        "variant": "baseline",
        "sandbox": "outer-container",
    }


class FakeEnvironment:
    def __init__(self, logs_dir: Path, payload: dict | None = None, return_code: int = 0):
        self.logs_dir = logs_dir
        self.payload = payload or result()
        self.return_code = return_code
        self.default_user = "agent"
        self.task_env_config = SimpleNamespace(workdir="/workspace")
        self.calls: list[dict] = []
        self.uploads: list[tuple[Path, str]] = []

    async def exec(self, command: str, **kwargs):
        self.calls.append({"command": command, **kwargs})
        if "hearth-run-agent.mjs" in command:
            (self.logs_dir / RESULT_FILENAME).write_text(
                json.dumps(self.payload), encoding="utf-8"
            )
            return SimpleNamespace(
                return_code=self.return_code,
                stdout="agent stdout",
                stderr="agent stderr",
            )
        if command == "pwd":
            return SimpleNamespace(return_code=0, stdout="/workspace\n", stderr="")
        return SimpleNamespace(return_code=0, stdout="", stderr="")

    async def upload_file(self, source: Path, target: str):
        self.uploads.append((Path(source), target))
        destination = self.logs_dir / Path(target).name
        destination.write_bytes(Path(source).read_bytes())


class HearthAgentTest(unittest.IsolatedAsyncioTestCase):
    def make_agent(self, logs_dir: Path) -> HearthAgent:
        return HearthAgent(
            logs_dir,
            model_name="openai/test-model",
            base_url="https://model.example/v1",
            extra_env={"HEARTH_MODEL_API_KEY": "top-secret"},
            max_duration_seconds=30,
            max_tokens=20_000,
            context_window_tokens=32_000,
            max_output_tokens=2_000,
            variant="context-compact",
        )

    async def test_run_uses_harbor_environment_and_redacts_secret_from_command(self) -> None:
        logs_dir = Path(tempfile.mkdtemp(prefix="hearth-adapter-"))
        environment = FakeEnvironment(logs_dir)
        context = AgentContext()
        agent = self.make_agent(logs_dir)

        await agent.run("fix the bug", environment, context)  # type: ignore[arg-type]

        run_call = next(call for call in environment.calls if "hearth-run-agent.mjs" in call["command"])
        command = run_call["command"]
        self.assertNotIn("top-secret", command)
        self.assertEqual(run_call["env"]["HEARTH_MODEL_API_KEY"], "top-secret")
        self.assertEqual(run_call["env"]["HEARTH_BASE_URL"], "https://model.example/v1")
        self.assertEqual(run_call["cwd"], "/workspace")
        for flag, value in {
            "--protocol": "openai-chat",
            "--sandbox": "outer-container",
            "--variant": "context-compact",
            "--max-duration": "30",
            "--max-tokens": "20000",
        }.items():
            self.assertEqual(command.split().index(flag).__class__, int)
            self.assertEqual(command.split()[command.split().index(flag) + 1], value)
        self.assertEqual(context.n_input_tokens, 10)
        self.assertEqual(context.n_cache_tokens, 4)
        self.assertEqual(context.n_output_tokens, 5)
        self.assertEqual(context.metadata["hearth"]["compactions"], 1)
        self.assertTrue((logs_dir / "instruction.txt").is_file())
        self.assertTrue((logs_dir / "hearth.stdout.log").is_file())
        self.assertTrue((logs_dir / "hearth.stderr.log").is_file())

    async def test_structured_nonzero_result_is_not_an_adapter_error(self) -> None:
        logs_dir = Path(tempfile.mkdtemp(prefix="hearth-adapter-"))
        environment = FakeEnvironment(logs_dir, payload=result("budget_exceeded"), return_code=1)
        context = AgentContext()
        agent = self.make_agent(logs_dir)

        await agent.run("task", environment, context)  # type: ignore[arg-type]

        self.assertEqual(context.n_input_tokens, 10)
        self.assertEqual(context.metadata["hearth"]["status"], "budget_exceeded")

    async def test_process_error_result_is_supported(self) -> None:
        logs_dir = Path(tempfile.mkdtemp(prefix="hearth-adapter-"))
        payload = result("error")
        payload["failure"] = {"code": "BENCHMARK_PROCESS_FAILED", "message": "boom"}
        environment = FakeEnvironment(logs_dir, payload=payload, return_code=2)
        context = AgentContext()
        agent = self.make_agent(logs_dir)

        with self.assertRaises(AdapterError):
            await agent.run("task", environment, context)  # type: ignore[arg-type]

        self.assertEqual(context.metadata["hearth"]["status"], "error")

    async def test_rejects_wrong_schema(self) -> None:
        with self.assertRaises(AdapterError):
            HearthAgent._parse('{"schemaVersion":"other","status":"completed"}')

    async def test_requires_model_and_endpoint(self) -> None:
        logs_dir = Path(tempfile.mkdtemp(prefix="hearth-adapter-"))
        agent = HearthAgent(logs_dir)
        with self.assertRaises(AdapterError):
            await agent.run("task", FakeEnvironment(logs_dir), AgentContext())  # type: ignore[arg-type]

    async def test_reports_node_requirement_during_install(self) -> None:
        logs_dir = Path(tempfile.mkdtemp(prefix="hearth-adapter-"))
        environment = FakeEnvironment(logs_dir)
        agent = self.make_agent(logs_dir)
        await agent.install(environment)  # type: ignore[arg-type]
        self.assertTrue(any("node -e" in call["command"] for call in environment.calls))


if __name__ == "__main__":
    unittest.main()
