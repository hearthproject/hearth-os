import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { relative, resolve, sep } from "node:path";
import {
  ensureSandboxTemp,
  SandboxUnavailableError,
  SandboxUnsupportedPolicyError,
  type ConfinedCommand,
  type SandboxProvider,
  type SandboxRequest
} from "@hearth/agent-runtime";

export interface DockerCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type DockerCommandRunner = (argv: readonly string[]) => Promise<DockerCommandResult>;

export interface DockerSandboxOptions {
  dockerPath?: string;
  image?: string;
  cpus?: number;
  memory?: string;
  pidsLimit?: number;
  readOnlyRootfs?: boolean;
  runner?: DockerCommandRunner;
  probe?: boolean;
}

const DEFAULT_IMAGE = "node:22-bookworm-slim";
const CONTAINER_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const HOST_ONLY_ENV = new Set([
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "SYSTEMDRIVE",
  "SystemDrive",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "ProgramW6432",
  "CommonProgramFiles",
  "PSModulePath",
  "HOMEDRIVE",
  "HOMEPATH",
  "USERNAME",
  "USERDOMAIN",
  "LOGONSERVER",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "PROCESSOR_IDENTIFIER",
  "OS"
]);

function defaultRunner(dockerPath: string): DockerCommandRunner {
  return (argv) =>
    new Promise((resolvePromise, reject) => {
      const child = spawn(argv[0] ?? dockerPath, argv.slice(1), { windowsHide: true });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (code) => resolvePromise({ stdout, stderr, exitCode: code ?? 1 }));
    });
}

/**
 * Ephemeral per-command Docker sandbox. The workspace is bind-mounted at
 * /workspace, the rootfs is read-only by default, and every capability is
 * dropped. The container exits with the command, so no state leaks between
 * shell calls outside the workspace.
 */
export class DockerSandboxProvider implements SandboxProvider {
  readonly id = "docker";
  private readonly dockerPath: string;
  private readonly image: string;
  private readonly cpus: number;
  private readonly memory: string;
  private readonly pidsLimit: number;
  private readonly readOnlyRootfs: boolean;
  private readonly run: DockerCommandRunner;
  private readonly shouldProbe: boolean;
  private probePromise: Promise<void> | null = null;

  constructor(options: DockerSandboxOptions = {}) {
    this.dockerPath = options.dockerPath ?? process.env.HEARTH_DOCKER_PATH ?? "docker";
    this.image = options.image ?? process.env.HEARTH_SANDBOX_IMAGE ?? DEFAULT_IMAGE;
    this.cpus = options.cpus ?? Number(process.env.HEARTH_DOCKER_CPUS ?? 2);
    this.memory = options.memory ?? process.env.HEARTH_DOCKER_MEMORY ?? "2g";
    this.pidsLimit = options.pidsLimit ?? Number(process.env.HEARTH_DOCKER_PIDS ?? 256);
    this.readOnlyRootfs = options.readOnlyRootfs ?? process.env.HEARTH_DOCKER_READONLY_ROOTFS !== "0";
    this.run = options.runner ?? defaultRunner(this.dockerPath);
    this.shouldProbe = options.probe ?? true;
  }

  async probe(): Promise<void> {
    if (!this.probePromise) {
      this.probePromise = this.runProbe().catch((error: unknown) => {
        this.probePromise = null;
        throw error;
      });
    }
    return this.probePromise;
  }

  private async runProbe(): Promise<void> {
    const daemon = await this.run([this.dockerPath, "version", "--format", "{{.Server.Version}}"]);
    if (daemon.exitCode !== 0) {
      throw new SandboxUnavailableError(
        `Docker 不可用：${(daemon.stderr || daemon.stdout).trim() || "docker version 失败"}`
      );
    }
    const image = await this.run([this.dockerPath, "image", "inspect", this.image, "--format", "{{.Id}}"]);
    if (image.exitCode !== 0) {
      throw new SandboxUnavailableError(
        `Docker 镜像不存在：${this.image}。请先执行 docker pull ${this.image}，沙箱不会自动拉取镜像。`
      );
    }
  }

  async confine(request: SandboxRequest): Promise<ConfinedCommand> {
    if (this.shouldProbe) await this.probe();
    const policy = request.policy;
    if (request.pty) {
      throw new SandboxUnsupportedPolicyError("Docker sandbox 不支持 ConPTY；请使用普通管道");
    }
    const workspaceRoot = resolve(policy.workspaceRoot);
    const cwd = resolve(request.cwd);
    const rel = relative(workspaceRoot, cwd);
    if (rel.startsWith("..") || rel.split(sep).includes("..")) {
      throw new SandboxUnsupportedPolicyError(`命令 cwd 不在工作区内：${cwd}`);
    }
    // Docker bind mounts require the source to exist; a clean host (CI Linux,
    // first run) has neither the session temp dir nor the workspace cache.
    ensureSandboxTemp(policy);
    const containerCwd = rel ? `/workspace/${rel.replaceAll(sep, "/")}` : "/workspace";
    const name = `hearth-${safeName(policy.sessionId)}-${createHash("sha256").update(`${policy.sessionId}:${Date.now()}:${Math.random()}`).digest("hex").slice(0, 8)}`;
    const networkArg = policy.networkMode === "deny" || (policy.networkMode === "allowlist" && policy.networkHosts.length === 0)
      ? "none"
      : "bridge";
    if (policy.networkMode === "allowlist" && !policy.env.HTTPS_PROXY && !policy.env.HTTP_PROXY) {
      throw new SandboxUnsupportedPolicyError(
        "networkMode=allowlist 需要 egress proxy；当前没有注入 HTTP(S)_PROXY，拒绝以 open 网络启动容器"
      );
    }
    const args = [
      this.dockerPath,
      "run",
      "--rm",
      "--init",
      "-i",
      "--name",
      name,
      "--label",
      `hearth.session=${safeName(policy.sessionId)}`,
      "--pids-limit",
      String(this.pidsLimit),
      "--memory",
      this.memory,
      "--cpus",
      String(this.cpus),
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--network",
      networkArg,
      "--workdir",
      containerCwd,
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,size=512m",
      "--tmpfs",
      "/run:rw,noexec,nosuid,size=64m",
      "--mount",
      `type=bind,src=${policy.workspaceRoot},dst=/workspace${policy.mode === "read-only" ? ",readonly" : ""}`,
      "--mount",
      `type=bind,src=${policy.tempRoot},dst=/hearth/tmp`,
      "-e",
      "HOME=/hearth/tmp/home",
      "-e",
      "TMPDIR=/hearth/tmp",
      "-e",
      "HEARTH_SANDBOX=docker"
    ];
    if (this.readOnlyRootfs) args.push("--read-only");
    const hostUid = typeof process.getuid === "function" ? process.getuid() : null;
    if (hostUid !== null) {
      const hostGid = typeof process.getgid === "function" ? process.getgid() : hostUid;
      args.push("--user", `${hostUid}:${hostGid}`);
    }
    args.push("-e", `PATH=${CONTAINER_PATH}`);
    for (const [key, value] of Object.entries(policy.env)) {
      if (HOST_ONLY_ENV.has(key)) continue;
      args.push("-e", `${key}=${value}`);
    }
    // The host shell on Windows is PowerShell, which the Linux image cannot
    // exec. The shell tool always puts the full command string last, so run
    // that string through bash inside the container instead.
    const hostShell = request.argv[0] ?? "";
    const command = request.argv[request.argv.length - 1] ?? "";
    const containerArgv = process.platform === "win32" && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(hostShell)
      ? ["/bin/bash", "-lc", command]
      : request.argv;
    args.push(this.image, ...containerArgv);
    return {
      argv: args,
      cwd: workspaceRoot,
      env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
      backend: "docker",
      enforcement: this.readOnlyRootfs ? "full" : "partial",
      networkEnforcement: policy.networkMode === "deny" ? "full" : policy.networkMode === "allowlist" ? "proxy-partial" : "none",
      denialSignatures: ["Permission denied", "Operation not permitted", "Read-only file system", "EACCES", "EPERM"],
      runnerFailureRules: [
        {
          allowedExitCodes: [125, 126, 127],
          fatalSignatures: ["docker: Error response from daemon", "OCI runtime exec failed"]
        }
      ]
    };
  }
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 40) || "session";
}
