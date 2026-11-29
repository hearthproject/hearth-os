from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from hearth_agent import AdapterError, HearthAgent  # noqa: E402


FAKE_RESULT = {
    "schemaVersion": "hearth-bench-agent-result/1",
    "benchmark": True,
    "status": "completed",
    "summary": "ok",
    "turns": 3,
    "toolCalls": 2,
    "usage": {"inputTokens": 10, "outputTokens": 5},
    "outputs": [],
}


def make_root(result: dict | None = None) -> Path:
    root = Path(tempfile.mkdtemp(prefix="hearth-adapter-"))
    (root / "scripts" / "bench").mkdir(parents=True)
    (root / "scripts" / "bench" / "run-agent.ts").write_text("// stub\n", encoding="utf-8")
    tsx = root / "node_modules" / "tsx" / "dist" / "cli.mjs"
    tsx.parent.mkdir(parents=True)
    tsx.write_text(
        "import json,sys\nprint(json.dumps(" + repr(result if result is not None else FAKE_RESULT) + "))\n",
        encoding="utf-8",
    )
    return root


class HearthAgentTest(unittest.TestCase):
    def test_build_command_contract(self) -> None:
        root = make_root()
        agent = HearthAgent(root, "test-model", base_url="http://127.0.0.1:9/v1", api_key="secret")
        command = list(agent.build_command(root, root / "instruction.txt", root / "out"))
        for flag in ("--benchmark", "--json-out", "--max-duration", "--max-tokens", "--sandbox", "docker"):
            self.assertIn(flag, command)
        self.assertEqual(command[command.index("--model") + 1], "test-model")

    def test_run_parses_stable_json_and_writes_instruction(self) -> None:
        root = make_root()
        agent = HearthAgent(root, "m", base_url="http://x", api_key="k", node=sys.executable)
        payload = agent.run(root, "fix the bug")
        self.assertEqual(payload["status"], "completed")
        self.assertEqual(payload["turns"], 3)
        self.assertTrue((Path(payload["outDir"]) / "instruction.txt").is_file())

    def test_rejects_wrong_schema(self) -> None:
        root = make_root({"schemaVersion": "other", "status": "completed"})
        agent = HearthAgent(root, "m", base_url="http://x", api_key="k", node=sys.executable)
        with self.assertRaises(AdapterError):
            agent.run(root, "x")

    def test_missing_credentials_fail_loudly(self) -> None:
        root = make_root()
        agent = HearthAgent(root, "m")
        with self.assertRaises(AdapterError):
            agent.build_command(root, root / "i.txt", root / "o")


if __name__ == "__main__":
    unittest.main()
