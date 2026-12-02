"""Harbor 0.27 installed-agent adapter for Hearth.

Harbor owns container lifecycle and isolation. Hearth runs as a self-contained
Node bundle inside the task container with its own nested sandbox disabled.
Credentials are passed through Harbor's scoped exec environment rather than a
command line or a persistent config file.
"""

from __future__ import annotations

import json
import shlex
from pathlib import Path, PurePosixPath
from typing import Annotated, Any, override

from pydantic import Field

from harbor.agents.agent_auth_resolution import ModelConnectionSpec, ProviderAccess
from harbor.agents.capabilities import AgentCapabilities
from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.agents.options import Cli, InstalledAgentOptions
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext
from harbor.models.model_api_format import ModelApiFormat

RESULT_SCHEMA = "hearth-bench-agent-result/1"
RESULT_FILENAME = "hearth-result.json"
BUNDLE_FILENAME = "hearth-run-agent.mjs"
REMOTE_AGENT_DIR = PurePosixPath("/installed-agent/hearth")


class AdapterError(RuntimeError):
    """Hearth failed to launch or returned an invalid result contract."""


class HearthOptions(InstalledAgentOptions):
    max_duration_seconds: Annotated[
        int,
        Cli("--max-duration"),
    ] = Field(default=1_800, ge=1)
    max_tokens: Annotated[
        int,
        Cli("--max-tokens"),
    ] = Field(default=240_000, ge=1_000)
    context_window_tokens: Annotated[
        int,
        Cli("--context-window"),
    ] = Field(default=128_000, ge=1_000)
    max_output_tokens: Annotated[
        int,
        Cli("--max-output"),
    ] = Field(default=8_000, ge=1)
    variant: Annotated[
        str,
        Cli("--variant"),
    ] = Field(default="baseline")


class HearthAgent(BaseInstalledAgent):
    """Run Hearth's benchmark loop inside a Harbor task container."""

    options_model = HearthOptions
    options: HearthOptions

    capabilities = AgentCapabilities(base_url=True)
    MODEL_CONNECTION = ModelConnectionSpec(
        default_provider="openai",
        agent_provider_access=ProviderAccess(
            api_key_candidate_names=["HEARTH_MODEL_API_KEY", "OPENAI_API_KEY"],
            base_url_candidate_names=["HEARTH_BASE_URL", "OPENAI_BASE_URL"],
        ),
        api_key_destination_names={"default": "HEARTH_MODEL_API_KEY"},
        base_url_destination_names={"default": "HEARTH_BASE_URL"},
        supported_api_formats=[
            ModelApiFormat.OPENAI_CHAT_COMPLETIONS,
            ModelApiFormat.OPENAI_RESPONSES,
        ],
        default_api_format_by_provider={
            "default": ModelApiFormat.OPENAI_CHAT_COMPLETIONS,
        },
    )

    @staticmethod
    @override
    def name() -> str:
        return "hearth"

    @override
    def version(self) -> str | None:
        return self._version or "local"

    @override
    def get_version_command(self) -> str | None:
        return None

    @property
    def _bundle_path(self) -> Path:
        source = Path(__file__).resolve().with_name(BUNDLE_FILENAME)
        if source.is_file():
            return source
        built = (
            Path(__file__).resolve().parent.parent
            / "dist"
            / BUNDLE_FILENAME
        )
        if built.is_file():
            return built
        raise AdapterError(
            f"Missing {BUNDLE_FILENAME}; run `npm run bench:build` in hearth-os"
        )

    @property
    def _remote_bundle_path(self) -> PurePosixPath:
        return REMOTE_AGENT_DIR / BUNDLE_FILENAME

    @property
    def _remote_result_path(self) -> PurePosixPath:
        return self.environment_logs_dir / RESULT_FILENAME

    @property
    def _remote_run_dir(self) -> PurePosixPath:
        return self.environment_logs_dir / "hearth-run"

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        await self.ensure_system_dependencies(
            environment,
            ("bash", "ca_certificates", "nodejs"),
        )
        check = await environment.exec(
            command=(
                "command -v node >/dev/null 2>&1 && "
                "node -e 'process.exit(Number(process.versions.node.split(`.`)[0]) >= 18 ? 0 : 1)'"
            ),
            user="root",
        )
        if check.return_code != 0:
            raise RuntimeError("Hearth requires Node.js 18 or newer in the task image")
        await self.exec_as_root(
            environment,
            command=f"mkdir -p {shlex.quote(REMOTE_AGENT_DIR.as_posix())}",
        )

    @override
    async def configure(self, environment: BaseEnvironment) -> None:
        await self._upload_agent_owned_file(
            environment,
            self._bundle_path,
            self._remote_bundle_path.as_posix(),
        )

    @override
    @with_prompt_template
    async def run(
        self, instruction: str, environment: BaseEnvironment, context: AgentContext
    ) -> None:
        if not self.model_name:
            raise AdapterError("Harbor did not provide a model name")
        connection = self.model_connection
        model = connection.model_id or self.model_name
        base_url = connection.execution_base_url or connection.candidate_base_url
        if not base_url:
            raise AdapterError(
                "Missing model base URL; pass --base-url or set HEARTH_BASE_URL"
            )

        api_format = (
            connection.model_api_format
            or ModelApiFormat.OPENAI_CHAT_COMPLETIONS
        )
        protocol = {
            ModelApiFormat.OPENAI_CHAT_COMPLETIONS: "openai-chat",
            ModelApiFormat.OPENAI_RESPONSES: "openai-responses",
        }.get(api_format)
        if protocol is None:
            raise AdapterError(f"Unsupported Hearth API format: {api_format}")

        workspace = await self._workspace(environment)
        instruction_path = self.environment_logs_dir / "instruction.txt"
        await self._upload_agent_owned_text(
            environment,
            instruction,
            instruction_path.as_posix(),
            filename="instruction.txt",
        )
        await self.exec_as_agent(
            environment,
            command=(
                f"mkdir -p {shlex.quote(self._remote_run_dir.as_posix())} "
                f"&& rm -f {shlex.quote(self._remote_result_path.as_posix())}"
            ),
        )

        command = shlex.join(
            [
                "node",
                self._remote_bundle_path.as_posix(),
                "--workspace",
                workspace,
                "--goal-file",
                instruction_path.as_posix(),
                "--out",
                self._remote_run_dir.as_posix(),
                "--model",
                model,
                "--protocol",
                protocol,
                "--benchmark",
                "--sandbox",
                "outer-container",
                "--json-out",
                self._remote_result_path.as_posix(),
                "--max-duration",
                str(self.options.max_duration_seconds),
                "--max-tokens",
                str(self.options.max_tokens),
                "--context-window",
                str(self.options.context_window_tokens),
                "--max-output",
                str(self.options.max_output_tokens),
                "--variant",
                self.options.variant,
            ]
        )
        env = {
            "HEARTH_BASE_URL": base_url,
        }
        if connection.api_key is not None:
            env["HEARTH_MODEL_API_KEY"] = connection.api_key

        completed = await environment.exec(
            command=command,
            user=None,
            env=env,
            cwd=workspace,
            timeout_sec=self.options.max_duration_seconds + 120,
        )
        self._persist_process_logs(completed)
        payload = await self._read_result(environment)
        if payload is not None:
            self._populate_context(context, payload)
        if payload is None:
            raise AdapterError(
                f"Hearth exited {completed.return_code} without writing a valid result JSON"
            )
        # Exit 1 is part of the result contract: the process produced a valid
        # structured result whose status is failed/cancelled/budget_exceeded.
        # Only invocation failures (exit 2) or missing results are adapter errors.
        if completed.return_code not in (0, 1):
            failure = payload.get("failure")
            detail = json.dumps(failure, ensure_ascii=False) if failure else ""
            raise AdapterError(
                f"Hearth invocation failed with exit {completed.return_code}"
                f"{': ' + detail if detail else ''}"
            )

    @override
    def populate_context_post_run(self, context: AgentContext) -> None:
        payload = self._load_result_from_host()
        if payload is not None:
            self._populate_context(context, payload)

    async def _workspace(self, environment: BaseEnvironment) -> str:
        configured = getattr(environment.task_env_config, "workdir", None)
        if configured:
            return str(configured)
        result = await environment.exec(command="pwd", user=None)
        workspace = (result.stdout or "").strip()
        if result.return_code != 0 or not workspace:
            raise AdapterError("Could not resolve the task workspace directory")
        return workspace

    async def _upload_agent_owned_text(
        self,
        environment: BaseEnvironment,
        content: str,
        remote_path: str,
        *,
        filename: str,
    ) -> None:
        import tempfile

        with tempfile.TemporaryDirectory(prefix="hearth-harbor-") as temp_dir:
            source = Path(temp_dir) / filename
            source.write_text(content, encoding="utf-8")
            await self._upload_agent_owned_file(environment, source, remote_path)

    def _persist_process_logs(self, completed: Any) -> None:
        for name, value in (
            ("hearth.stdout.log", completed.stdout),
            ("hearth.stderr.log", completed.stderr),
        ):
            if isinstance(value, str):
                (self.logs_dir / name).write_text(value, encoding="utf-8")

    async def _read_result(
        self, environment: BaseEnvironment
    ) -> dict[str, Any] | None:
        payload = self._load_result_from_host()
        if payload is not None:
            return payload
        try:
            result = await environment.exec(
                command=f"cat {shlex.quote(self._remote_result_path.as_posix())}",
                user=None,
            )
        except RuntimeError:
            return None
        if getattr(result, "return_code", 1) != 0:
            return None
        return self._parse(getattr(result, "stdout", ""))

    def _load_result_from_host(self) -> dict[str, Any] | None:
        path = self.logs_dir / RESULT_FILENAME
        if not path.is_file():
            return None
        try:
            return self._parse(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeError, AdapterError):
            return None

    @staticmethod
    def _parse(raw: str) -> dict[str, Any]:
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError as error:
            raise AdapterError(f"Invalid Hearth result JSON: {error}") from error
        if not isinstance(payload, dict):
            raise AdapterError("Hearth result must be a JSON object")
        if payload.get("schemaVersion") != RESULT_SCHEMA:
            raise AdapterError(
                f"Unexpected Hearth schemaVersion: {payload.get('schemaVersion')!r}"
            )
        if payload.get("status") not in {
            "completed",
            "waiting_input",
            "failed",
            "cancelled",
            "budget_exceeded",
            "error",
        }:
            raise AdapterError(f"Unexpected Hearth status: {payload.get('status')!r}")
        usage = payload.get("usage")
        if usage is not None and not isinstance(usage, dict):
            raise AdapterError("Hearth usage must be a JSON object or null")
        return payload

    @staticmethod
    def _populate_context(context: AgentContext, payload: dict[str, Any]) -> None:
        usage = payload.get("usage")
        if isinstance(usage, dict):
            for key, attr in (
                ("inputTokens", "n_input_tokens"),
                ("cachedInputTokens", "n_cache_tokens"),
                ("outputTokens", "n_output_tokens"),
            ):
                value = usage.get(key)
                if isinstance(value, int) and not isinstance(value, bool):
                    setattr(context, attr, max(0, value))
        metrics = payload.get("metrics")
        context.metadata = {
            **(context.metadata or {}),
            "hearth": {
                "status": payload.get("status"),
                "turns": payload.get("turns"),
                "toolCalls": payload.get("toolCalls"),
                "variant": payload.get("variant"),
                "sandbox": payload.get("sandbox"),
                "model": payload.get("model"),
                "compactions": (
                    metrics.get("compactions")
                    if isinstance(metrics, dict)
                    else None
                ),
            },
        }
