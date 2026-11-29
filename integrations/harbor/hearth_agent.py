"""Harbor Terminal-Bench installed-agent adapter.

Harbor owns the container lifecycle; this adapter only translates one task
instruction into a `scripts/bench/run-agent.ts` invocation and validates the
stable JSON contract. It does not import Harbor so the contract can be tested
without the real dataset or harness.
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

RESULT_SCHEMA = "hearth-bench-agent-result/1"


class AdapterError(RuntimeError):
    """The agent process failed, timed out, or returned an invalid contract."""


@dataclass(frozen=True)
class HearthRun:
    command: Sequence[str]
    out_dir: str


class HearthAgent:
    def __init__(
        self,
        hearth_root: str | Path,
        model: str,
        *,
        base_url: str | None = None,
        api_key: str | None = None,
        protocol: str = "openai-chat",
        sandbox: str = "docker",
        max_duration_seconds: int = 1800,
        max_tokens: int = 240_000,
        node: str = "node",
        timeout_seconds: int | None = None,
    ) -> None:
        self.hearth_root = Path(hearth_root).resolve()
        self.model = model
        self.base_url = base_url or os.environ.get("OPENAI_BASE_URL")
        self.api_key = api_key or os.environ.get("HEARTH_MODEL_API_KEY") or os.environ.get("OPENAI_API_KEY")
        self.protocol = protocol
        self.sandbox = sandbox
        self.max_duration_seconds = max_duration_seconds
        self.max_tokens = max_tokens
        self.node = node
        self.timeout_seconds = timeout_seconds or max_duration_seconds + 120
        if not (self.hearth_root / "scripts" / "bench" / "run-agent.ts").is_file():
            raise AdapterError(f"hearth-os checkout not found at {self.hearth_root}")

    def build_command(self, workspace: str | Path, instruction_file: str | Path, out_dir: str | Path) -> Sequence[str]:
        if not self.base_url:
            raise AdapterError("Missing OPENAI_BASE_URL for the benchmark model")
        if not self.api_key:
            raise AdapterError("Missing HEARTH_MODEL_API_KEY or OPENAI_API_KEY")
        tsx = self.hearth_root / "node_modules" / "tsx" / "dist" / "cli.mjs"
        if not tsx.is_file():
            raise AdapterError("tsx is not installed; run npm install in hearth-os")
        return [
            self.node,
            str(tsx),
            str(self.hearth_root / "scripts" / "bench" / "run-agent.ts"),
            "--workspace", str(Path(workspace).resolve()),
            "--goal-file", str(Path(instruction_file).resolve()),
            "--out", str(Path(out_dir).resolve()),
            "--base-url", self.base_url,
            "--model", self.model,
            "--api-key", self.api_key,
            "--protocol", self.protocol,
            "--benchmark",
            "--sandbox", self.sandbox,
            "--json-out", str(Path(out_dir).resolve() / "agent.json"),
            "--max-duration", str(self.max_duration_seconds),
            "--max-tokens", str(self.max_tokens),
        ]

    def run(self, workspace: str | Path, instruction: str, *, out_dir: str | Path | None = None) -> dict[str, Any]:
        workspace = Path(workspace).resolve()
        out = Path(out_dir or tempfile.mkdtemp(prefix="hearth-harbor-")).resolve()
        out.mkdir(parents=True, exist_ok=True)
        instruction_file = out / "instruction.txt"
        instruction_file.write_text(instruction, encoding="utf-8")
        command = self.build_command(workspace, instruction_file, out)
        try:
            completed = subprocess.run(
                command,
                cwd=str(self.hearth_root),
                capture_output=True,
                text=True,
                timeout=self.timeout_seconds,
                check=False,
            )
        except subprocess.TimeoutExpired as error:
            raise AdapterError(f"agent timed out after {self.timeout_seconds}s") from error
        if completed.returncode not in (0, 1):
            raise AdapterError(f"agent exited {completed.returncode}: {completed.stderr[-2000:]}")
        payload = self._parse(completed.stdout)
        payload["outDir"] = str(out)
        return payload

    def _parse(self, stdout: str) -> dict[str, Any]:
        start = stdout.find("{")
        if start < 0:
            raise AdapterError("agent produced no JSON object on stdout")
        try:
            payload = json.loads(stdout[start:])
        except json.JSONDecodeError as error:
            raise AdapterError(f"invalid agent JSON: {error}") from error
        if payload.get("schemaVersion") != RESULT_SCHEMA:
            raise AdapterError(f"unexpected schemaVersion: {payload.get('schemaVersion')!r}")
        if payload.get("status") not in {"completed", "failed", "cancelled", "budget_exceeded", "error"}:
            raise AdapterError(f"unexpected status: {payload.get('status')!r}")
        payload.setdefault("turns", 0)
        payload.setdefault("toolCalls", 0)
        return payload


def redact(value: str | None) -> str:
    if not value:
        return ""
    return "***" if len(value) <= 8 else f"{value[:4]}***{value[-2:]}"
