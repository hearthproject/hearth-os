import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  createPackageSnapshot,
  readPackageSnapshot,
  restorePackageSnapshot,
  type PackageSnapshotV1,
  type RestoredPackageSnapshotV1
} from "./plugin-package-snapshot.ts";
import {
  validatePluginManifestV1,
  type HearthPluginManifestV1,
  type PluginPackageResultV1,
  type PluginSourceV1
} from "@hearth/plugin-api";

const MAX_PROCESS_OUTPUT_BYTES = 2 * 1024 * 1024;

export type PluginPackageSourceKind = "npm" | "git" | "tarball" | "local";

export interface PluginPackageInstallInput {
  kind: PluginPackageSourceKind;
  locator: string;
  version?: string;
  packageName?: string;
  approvedBuilds?: string[];
  signal?: AbortSignal;
  /** Internal reservation that links the package marker to a persisted plugin operation. */
  reservedOperationId?: string;
}

export interface PluginPackageInstallResult {
  installOperationId: string;
  manifest: HearthPluginManifestV1;
  source: PluginSourceV1;
  installedPath: string;
  packageResult: PluginPackageResultV1;
  pendingBuilds: string[];
}

export interface GeneratedPluginInstallInput {
  manifest: HearthPluginManifestV1;
  files: Array<{ path: string; content: string; sha256: string }>;
  dependencies?: string[];
  approvedBuilds?: string[];
  signal?: AbortSignal;
}

interface InstallMarkerCandidate {
  sha256: string;
  manifestId: string;
  manifestVersion: string;
}

interface InstallMarker {
  schemaVersion: 1;
  state: "prepared" | "candidate-ready";
  operationId: string;
  target: string;
  staging: string;
  backup: string | null;
  candidate: InstallMarkerCandidate | null;
  startedAt: string;
}

export interface InterruptedPackageRecovery {
  recovered: boolean;
  operationId: string | null;
  action: "none" | "rolled-back" | "removed-candidate" | "invalid-marker";
  markerValid: boolean;
  target: string | null;
  candidateSha256: string | null;
  candidateVerified: boolean;
  message: string;
}

export class PluginPackageError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "PluginPackageError";
  }
}

export class PluginPackageInstaller {
  readonly root: string;
  readonly installedRoot: string;
  private readonly stagingRoot: string;
  private readonly markerPath: string;
  private readonly lockPath: string;
  private readonly now: () => Date;

  constructor(root: string, now: () => Date = () => new Date()) {
    this.root = root;
    this.installedRoot = join(root, "installed");
    this.stagingRoot = join(root, "staging");
    this.markerPath = join(root, "install-pending.json");
    this.lockPath = join(root, "install.lock");
    this.now = now;
    mkdirSync(this.installedRoot, { recursive: true });
    mkdirSync(this.stagingRoot, { recursive: true });
  }

  async recoverInterrupted(): Promise<InterruptedPackageRecovery> {
    if (!existsSync(this.markerPath)) {
      this.removeStaleLock();
      return {
        recovered: false,
        operationId: null,
        action: "none",
        markerValid: true,
        target: null,
        candidateSha256: null,
        candidateVerified: false,
        message: "没有待恢复的插件包操作"
      };
    }
    this.prepareRecoveryLock();
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.markerPath, "utf8"));
    } catch {
      const corrupt = `${this.markerPath}.corrupt-${this.now().getTime()}`;
      renameSync(this.markerPath, corrupt);
      return {
        recovered: false,
        operationId: null,
        action: "invalid-marker",
        markerValid: false,
        target: null,
        candidateSha256: null,
        candidateVerified: false,
        message: `安装 marker 已损坏并移到 ${corrupt}`
      };
    }
    const marker = this.normalizeMarker(raw);
    if (!marker) {
      const corrupt = `${this.markerPath}.corrupt-${this.now().getTime()}`;
      renameSync(this.markerPath, corrupt);
      return {
        recovered: false,
        operationId: null,
        action: "invalid-marker",
        markerValid: false,
        target: null,
        candidateSha256: null,
        candidateVerified: false,
        message: `安装 marker 结构无效并移到 ${corrupt}`
      };
    }
    this.assertMarkerPaths(marker);
    const verification = this.verifyMarkerCandidate(marker);
    let action: InterruptedPackageRecovery["action"] = "removed-candidate";
    if (marker.backup && existsSync(marker.backup)) {
      if (existsSync(marker.target)) rmSync(marker.target, { recursive: true, force: true });
      renameSync(marker.backup, marker.target);
      action = "rolled-back";
    } else if (existsSync(marker.target)) {
      rmSync(marker.target, { recursive: true, force: true });
    }
    if (existsSync(marker.staging)) rmSync(marker.staging, { recursive: true, force: true });
    rmSync(this.markerPath, { force: true });
    return {
      recovered: true,
      operationId: marker.operationId,
      action,
      markerValid: true,
      target: marker.target,
      candidateSha256: marker.candidate?.sha256 ?? null,
      candidateVerified: verification.ok,
      message: verification.ok
        ? `已恢复候选前的插件包状态：${action}`
        : `已恢复候选前的插件包状态：${action}；候选复核失败：${verification.message}`
    };
  }

  /**
   * Keep package files staged until the candidate generation has activated.
   * The marker deliberately survives a crash so the next boot can roll the
   * package directory back to its last committed state.
   */
  async commit(operationId: string): Promise<void> {
    const release = this.acquireLock();
    try {
      const marker = this.readMarker();
      if (!marker || marker.operationId !== operationId) {
        throw new PluginPackageError("PACKAGE_OPERATION_NOT_FOUND", `安装操作 ${operationId} 不存在`);
      }
      if (marker.state !== "candidate-ready" || !marker.candidate) {
        throw new PluginPackageError("PACKAGE_RECOVERY_VERIFICATION_FAILED", "候选插件包尚未完成哈希与 manifest 记录", {
          operationId
        });
      }
      this.assertMarkerPaths(marker);
      const verification = this.verifyMarkerCandidate(marker);
      if (!verification.ok) {
        throw new PluginPackageError("PACKAGE_RECOVERY_VERIFICATION_FAILED", verification.message, {
          operationId,
          target: marker.target,
          expectedSha256: marker.candidate.sha256,
          expectedManifest: { id: marker.candidate.manifestId, version: marker.candidate.manifestVersion }
        });
      }
      if (marker.backup && existsSync(marker.backup)) rmSync(marker.backup, { recursive: true, force: true });
      if (existsSync(marker.staging)) rmSync(marker.staging, { recursive: true, force: true });
      rmSync(this.markerPath, { force: true });
    } finally {
      release();
    }
  }

  async rollback(operationId: string): Promise<void> {
    const release = this.acquireLock();
    try {
      const marker = this.readMarker();
      if (!marker || marker.operationId !== operationId) {
        throw new PluginPackageError("PACKAGE_OPERATION_NOT_FOUND", `安装操作 ${operationId} 不存在`);
      }
      this.assertMarkerPaths(marker);
      if (marker.target && existsSync(marker.target)) rmSync(marker.target, { recursive: true, force: true });
      if (marker.backup && existsSync(marker.backup)) renameSync(marker.backup, marker.target);
      if (existsSync(marker.staging)) rmSync(marker.staging, { recursive: true, force: true });
      rmSync(this.markerPath, { force: true });
    } finally {
      release();
    }
  }

  /** Capture the installed plugin tree (and lockfiles) before a change. */
  async snapshotInstalled(label?: string): Promise<PackageSnapshotV1> {
    const release = this.acquireLock();
    try {
      return createPackageSnapshot({
        root: this.root,
        installedRoot: this.installedRoot,
        now: this.now,
        ...(label ? { label } : {})
      });
    } finally {
      release();
    }
  }

  /** Restore a previously captured installed tree snapshot. */
  async restoreInstalled(snapshotPath: string): Promise<RestoredPackageSnapshotV1> {
    const release = this.acquireLock();
    try {
      const snapshot = readPackageSnapshot(this.root, snapshotPath);
      if (!snapshot) {
        throw new PluginPackageError("PACKAGE_SNAPSHOT_MISSING", `插件包快照不存在或已清理：${snapshotPath}`, { snapshotPath });
      }
      return restorePackageSnapshot({ root: this.root, installedRoot: this.installedRoot, snapshot });
    } finally {
      release();
    }
  }

  async install(input: PluginPackageInstallInput): Promise<PluginPackageInstallResult> {
    const locator = input.locator.trim();
    if (!locator) throw new PluginPackageError("PACKAGE_NOT_FOUND", "插件包来源不能为空");
    if (existsSync(this.markerPath)) {
      throw new PluginPackageError("PACKAGE_OPERATION_IN_PROGRESS", "另一个插件包安装尚未完成，请等待其提交或回滚", {
        marker: this.readMarker()
      });
    }
    const release = this.acquireLock();
    const operationId = input.reservedOperationId?.trim() || `pkg_${randomUUID()}`;
    const staging = join(this.stagingRoot, operationId);
    mkdirSync(staging, { recursive: true });
    const marker: InstallMarker = {
      schemaVersion: 1,
      state: "prepared",
      operationId,
      target: "",
      staging,
      backup: null,
      candidate: null,
      startedAt: this.now().toISOString()
    };
    writeFileSync(this.markerPath, JSON.stringify(marker), "utf8");
    try {
      const fetched = await this.fetch(input, staging);
      const manifest = this.readManifest(fetched.packageRoot);
      const pendingBuilds = this.pendingBuilds(manifest, fetched.packageRoot);
      this.assertBuildsApproved(pendingBuilds, input.approvedBuilds ?? []);
      const id = sanitizePathPart(`${manifest.id}@${manifest.version}`);
      const target = join(this.installedRoot, id);
      const backup = existsSync(target) ? join(this.installedRoot, `.backup-${operationId}`) : null;
      marker.target = target;
      marker.backup = backup;
      writeFileSync(this.markerPath, JSON.stringify(marker), "utf8");
      if (backup) renameSync(target, backup);
      try {
        cpSync(fetched.packageRoot, target, { recursive: true, force: true, errorOnExist: false });
        await this.runApprovedBuilds(target, pendingBuilds, input.approvedBuilds ?? [], input.signal);
      } catch (error) {
        if (existsSync(target)) rmSync(target, { recursive: true, force: true });
        if (backup && existsSync(backup)) renameSync(backup, target);
        throw error;
      }
      const installedManifest = this.readManifest(target);
      const sha256 = treeSha256(target);
      marker.state = "candidate-ready";
      marker.candidate = {
        sha256,
        manifestId: installedManifest.id,
        manifestVersion: installedManifest.version
      };
      writeFileSync(this.markerPath, JSON.stringify(marker), "utf8");
      const lockfile =
        [
          join(staging, "package-lock.json"),
          join(target, "package-lock.json"),
          join(target, "npm-shrinkwrap.json")
        ].find((path) => existsSync(path)) ?? null;
      const source: PluginSourceV1 = {
        kind: input.kind,
        locator: target,
        integrity: fetched.integrity,
        resolvedSha256: sha256,
        commit: fetched.commit,
        lockfile: lockfile ? relative(this.root, lockfile) : null
      };
      const normalizedManifest: HearthPluginManifestV1 = {
        ...installedManifest,
        source
      };
      const result: PluginPackageInstallResult = {
        installOperationId: operationId,
        manifest: normalizedManifest,
        source,
        installedPath: target,
        pendingBuilds,
        packageResult: {
          sourceKind: input.kind,
          source: locator,
          integrity: source.integrity,
          sha256,
          lockfileSha256: lockfile ? fileSha256(lockfile) : null,
          packageSnapshot: null,
          lockfileSnapshot: null,
          installedPath: target,
          buildApproved:
            pendingBuilds.length === 0 || pendingBuilds.every((item) => input.approvedBuilds?.includes(item))
        }
      };
      return result;
    } catch (error) {
      if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
      if (marker.target) {
        if (existsSync(marker.target)) rmSync(marker.target, { recursive: true, force: true });
        if (marker.backup && existsSync(marker.backup)) renameSync(marker.backup, marker.target);
      }
      rmSync(this.markerPath, { force: true });
      if (error instanceof PluginPackageError) throw error;
      throw new PluginPackageError("PACKAGE_INSTALL_FAILED", error instanceof Error ? error.message : String(error));
    } finally {
      release();
    }
  }

  async installGenerated(input: GeneratedPluginInstallInput): Promise<PluginPackageInstallResult> {
    const sourceRoot = join(this.stagingRoot, `generated-${randomUUID()}`);
    mkdirSync(sourceRoot, { recursive: true });
    try {
      for (const file of input.files) {
        const absolute = resolve(sourceRoot, file.path);
        const relativePath = relative(sourceRoot, absolute).replaceAll("\\", "/");
        if (!relativePath || relativePath.startsWith("../") || isAbsolute(relativePath)) {
          throw new PluginPackageError("CODE_PATH_ESCAPE", `生成代码路径越界：${file.path}`);
        }
        mkdirSync(join(absolute, ".."), { recursive: true });
        writeFileSync(absolute, file.content, "utf8");
      }
      const packageJsonPath = join(sourceRoot, "package.json");
      const existingPackage = existsSync(packageJsonPath)
        ? (JSON.parse(readFileSync(packageJsonPath, "utf8")) as Record<string, unknown>)
        : {};
      const dependencies = Object.fromEntries(
        input.dependencies?.map((item) => {
          const separator = item.lastIndexOf("@");
          if (separator <= 0)
            throw new PluginPackageError("PLUGIN_DEPENDENCY_INVALID", `依赖必须使用 package@version：${item}`);
          return [item.slice(0, separator), item.slice(separator + 1)];
        }) ?? []
      );
      const existingDependencies =
        existingPackage.dependencies &&
        typeof existingPackage.dependencies === "object" &&
        !Array.isArray(existingPackage.dependencies)
          ? (existingPackage.dependencies as Record<string, unknown>)
          : {};
      const packageJson = {
        ...existingPackage,
        name: typeof existingPackage.name === "string" ? existingPackage.name : input.manifest.id,
        version: input.manifest.version,
        private: true,
        type: "module",
        ...(input.manifest.entry ? { main: input.manifest.entry } : {}),
        dependencies: { ...existingDependencies, ...dependencies },
        hearth: { manifest: "hearth.plugin.json" }
      };
      writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");
      writeFileSync(join(sourceRoot, "hearth.plugin.json"), `${JSON.stringify(input.manifest, null, 2)}\n`, "utf8");
      if (Object.keys(dependencies).length > 0) {
        await runNpm(
          ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--no-save"],
          input.signal,
          sourceRoot
        );
      }
      return await this.install({
        kind: "local",
        locator: sourceRoot,
        approvedBuilds: input.approvedBuilds ?? [],
        ...(input.signal ? { signal: input.signal } : {})
      });
    } finally {
      if (existsSync(sourceRoot)) rmSync(sourceRoot, { recursive: true, force: true });
    }
  }

  private async runApprovedBuilds(
    target: string,
    pendingBuilds: string[],
    approvedBuilds: string[],
    signal?: AbortSignal
  ): Promise<void> {
    for (const build of pendingBuilds) {
      if (!approvedBuilds.includes(build))
        throw new PluginPackageError("BUILD_NOT_APPROVED", `插件构建脚本尚未批准：${build}`, {
          pendingBuilds: [build]
        });
      const script = build.slice(build.lastIndexOf(":") + 1);
      if (!/^[A-Za-z0-9._:-]+$/.test(script))
        throw new PluginPackageError("BUILD_SCRIPT_INVALID", `插件构建脚本名称无效：${script}`);
      await runNpm(["run", script, "--silent"], signal, target);
    }
  }

  private normalizeMarker(value: unknown): InstallMarker | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const item = value as Record<string, unknown>;
    if (item.schemaVersion !== 1 || (item.state !== "prepared" && item.state !== "candidate-ready")) return null;
    if (typeof item.operationId !== "string" || !item.operationId) return null;
    if (typeof item.target !== "string" || typeof item.staging !== "string") return null;
    if (item.backup !== null && typeof item.backup !== "string") return null;
    if (item.candidate !== null) {
      if (!item.candidate || typeof item.candidate !== "object" || Array.isArray(item.candidate)) return null;
      const candidate = item.candidate as Record<string, unknown>;
      if (typeof candidate.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(candidate.sha256)) return null;
      if (typeof candidate.manifestId !== "string" || typeof candidate.manifestVersion !== "string") return null;
    }
    return item as unknown as InstallMarker;
  }

  private assertMarkerPaths(marker: InstallMarker): void {
    const installed = resolve(this.installedRoot);
    const staging = resolve(this.stagingRoot);
    const inside = (root: string, value: string): boolean => {
      const rel = relative(root, resolve(value));
      return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
    };
    if (!marker.target || !inside(installed, marker.target)) {
      throw new PluginPackageError("PACKAGE_RECOVERY_PATH_INVALID", "安装 marker 的目标目录越界", {
        target: marker.target
      });
    }
    if (marker.backup && !inside(installed, marker.backup)) {
      throw new PluginPackageError("PACKAGE_RECOVERY_PATH_INVALID", "安装 marker 的备份目录越界", {
        backup: marker.backup
      });
    }
    if (!inside(staging, marker.staging)) {
      throw new PluginPackageError("PACKAGE_RECOVERY_PATH_INVALID", "安装 marker 的 staging 目录越界", {
        staging: marker.staging
      });
    }
  }

  private verifyMarkerCandidate(marker: InstallMarker): { ok: boolean; message: string } {
    if (!marker.candidate) return { ok: false, message: "marker 没有候选哈希与 manifest" };
    if (!existsSync(marker.target)) return { ok: false, message: "候选安装目录不存在" };
    try {
      const actualSha256 = treeSha256(marker.target);
      if (actualSha256 !== marker.candidate.sha256) {
        return {
          ok: false,
          message: `候选目录哈希不匹配：expected=${marker.candidate.sha256} actual=${actualSha256}`
        };
      }
      const manifest = this.readManifest(marker.target);
      if (manifest.id !== marker.candidate.manifestId || manifest.version !== marker.candidate.manifestVersion) {
        return {
          ok: false,
          message: `候选 manifest 不匹配：expected=${marker.candidate.manifestId}@${marker.candidate.manifestVersion} actual=${manifest.id}@${manifest.version}`
        };
      }
      return { ok: true, message: "候选哈希与 manifest 复核通过" };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  private acquireLock(): () => void {
    let descriptor: number;
    try {
      descriptor = openSync(this.lockPath, "wx");
      writeFileSync(descriptor, JSON.stringify({ pid: process.pid, startedAt: this.now().toISOString() }), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new PluginPackageError("PACKAGE_OPERATION_IN_PROGRESS", "另一个 Hearth 进程正在执行插件包操作", {
          lock: this.lockPath
        });
      }
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      try {
        closeSync(descriptor);
      } catch {
        /* already closed */
      }
      rmSync(this.lockPath, { force: true });
    };
  }

  private prepareRecoveryLock(): void {
    if (!existsSync(this.lockPath)) return;
    try {
      const lock = JSON.parse(readFileSync(this.lockPath, "utf8")) as { pid?: unknown };
      const pid = typeof lock.pid === "number" ? lock.pid : 0;
      if (pid > 0 && isProcessAlive(pid)) {
        throw new PluginPackageError("PACKAGE_OPERATION_IN_PROGRESS", "插件包恢复被仍在运行的 Hearth 进程占用", {
          pid
        });
      }
    } catch (error) {
      if (error instanceof PluginPackageError) throw error;
    }
    rmSync(this.lockPath, { force: true });
  }

  private removeStaleLock(): void {
    if (!existsSync(this.lockPath)) return;
    try {
      const lock = JSON.parse(readFileSync(this.lockPath, "utf8")) as { pid?: unknown };
      if (typeof lock.pid === "number" && isProcessAlive(lock.pid)) return;
    } catch {
      /* malformed lock is stale */
    }
    rmSync(this.lockPath, { force: true });
  }

  private readMarker(): InstallMarker | null {
    if (!existsSync(this.markerPath)) return null;
    try {
      return this.normalizeMarker(JSON.parse(readFileSync(this.markerPath, "utf8")));
    } catch {
      return null;
    }
  }

  private async fetch(
    input: PluginPackageInstallInput,
    staging: string
  ): Promise<{ packageRoot: string; integrity: string | null; commit: string | null }> {
    if (input.kind === "local") {
      const source = resolve(input.locator);
      if (!existsSync(source) || !statSync(source).isDirectory())
        throw new PluginPackageError("PACKAGE_NOT_FOUND", `本地插件目录不存在：${source}`);
      const target = join(staging, "content");
      cpSync(source, target, { recursive: true, force: true });
      return { packageRoot: target, integrity: null, commit: null };
    }
    if (input.kind === "git") {
      const repository = join(staging, "repository");
      await runProcess(
        "git",
        ["clone", "--no-checkout", "--filter=blob:none", input.locator, repository],
        input.signal
      );
      const requested = input.version?.trim();
      if (requested)
        await runProcess("git", ["-C", repository, "fetch", "--depth=1", "origin", requested], input.signal);
      await runProcess("git", ["-C", repository, "checkout", "--detach", requested || "HEAD"], input.signal);
      const commit = (await runProcess("git", ["-C", repository, "rev-parse", "HEAD"], input.signal)).trim();
      if (!/^[0-9a-f]{40}$/i.test(commit))
        throw new PluginPackageError("GIT_COMMIT_INVALID", "Git 插件必须锁定 40 位 commit SHA");
      return { packageRoot: repository, integrity: null, commit: commit.toLowerCase() };
    }
    const spec =
      input.kind === "npm" ? `${input.locator}${input.version ? `@${input.version}` : ""}` : resolve(input.locator);
    await runNpm(
      ["install", "--prefix", staging, "--ignore-scripts", "--no-audit", "--no-fund", "--no-save", spec],
      input.signal,
      staging
    );
    const packageName = input.packageName ?? input.locator;
    const packageRoot = join(staging, "node_modules", packageName.split("/").join("\\"));
    if (!existsSync(packageRoot))
      throw new PluginPackageError("PACKAGE_NOT_FOUND", `安装完成但找不到包目录：${packageName}`);
    let integrity: string | null = null;
    if (input.kind === "npm") {
      try {
        const info = JSON.parse(
          await runNpm(
            ["view", `${input.locator}@${input.version ?? "latest"}`, "dist.integrity", "--json"],
            input.signal
          )
        ) as string;
        integrity = typeof info === "string" ? info : null;
      } catch {
        integrity = null;
      }
    }
    return { packageRoot, integrity, commit: null };
  }

  private readManifest(packageRoot: string): HearthPluginManifestV1 {
    const packageJsonPath = join(packageRoot, "package.json");
    if (!existsSync(packageJsonPath))
      throw new PluginPackageError("PLUGIN_MANIFEST_NOT_FOUND", "插件包缺少 package.json");
    const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8")) as { hearth?: { manifest?: string } };
    const relativeManifest = packageJson.hearth?.manifest ?? "hearth.plugin.json";
    const manifestPath = join(packageRoot, relativeManifest);
    if (!existsSync(manifestPath))
      throw new PluginPackageError("PLUGIN_MANIFEST_NOT_FOUND", `插件包缺少 ${relativeManifest}`);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as HearthPluginManifestV1;
    const validation = validatePluginManifestV1(manifest);
    if (!validation.ok)
      throw new PluginPackageError("INVALID_PLUGIN_MANIFEST", validation.errors.join(", "), {
        errors: validation.errors
      });
    return manifest;
  }

  private pendingBuilds(manifest: HearthPluginManifestV1, packageRoot: string): string[] {
    const packageJson = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    const declared = new Set([...manifest.build.scripts, ...manifest.permissions.buildScripts]);
    if (manifest.build.requiresBuild) declared.add("build");
    return [...declared]
      .filter((script) => Boolean(packageJson.scripts?.[script]))
      .sort()
      .map((script) => `${manifest.id}@${manifest.version}:${script}`);
  }

  private assertBuildsApproved(pending: string[], approved: string[]): void {
    const missing = pending.filter((item) => !approved.includes(item));
    if (missing.length)
      throw new PluginPackageError("BUILD_NOT_APPROVED", "插件构建脚本尚未批准", { pendingBuilds: missing });
  }
}

async function runNpm(args: string[], signal?: AbortSignal, cwd?: string): Promise<string> {
  return await runProcess(process.execPath, [npmCliPath(), ...args], signal, cwd);
}

function npmCliPath(): string {
  const candidates = [
    process.env.npm_execpath,
    join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")
  ].filter((value): value is string => Boolean(value));
  const cli = candidates.find((value) => value.endsWith("npm-cli.js") && existsSync(value));
  if (!cli) {
    throw new PluginPackageError("PACKAGE_COMMAND_FAILED", "找不到 npm CLI", { candidates });
  }
  return cli;
}

export async function runProcess(file: string, args: string[], signal?: AbortSignal, cwd?: string): Promise<string> {
  return await new Promise<string>((resolvePromise, reject) => {
    const child = spawn(file, args, {
      cwd,
      windowsHide: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1", npm_config_update_notifier: "false" }
    });
    let output = "";
    let settled = false;
    const append = (chunk: Buffer) => {
      if (output.length >= MAX_PROCESS_OUTPUT_BYTES) return;
      output += chunk.toString("utf8").slice(0, MAX_PROCESS_OUTPUT_BYTES - output.length);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timeout = setTimeout(() => terminate(child.pid), 10 * 60_000);
    const abort = () => terminate(child.pid);
    signal?.addEventListener("abort", abort, { once: true });
    const finish = (error?: Error, code?: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) reject(new PluginPackageError("OPERATION_CANCELLED", "插件包操作已取消"));
      else if (error) reject(error);
      else if (code !== 0)
        reject(
          new PluginPackageError(
            "PACKAGE_COMMAND_FAILED",
            `${basename(file)} 退出码 ${code ?? "unknown"}：${output.slice(-4_000)}`
          )
        );
      else resolvePromise(output);
    };
    child.once("error", (error) => finish(error));
    child.once("close", (code) => finish(undefined, code));
  });
}

function terminate(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already exited */
      }
    }
  }
}


function sanitizePathPart(value: string): string {
  return (
    value
      .replace(/[^a-z0-9._@-]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 160) || "plugin"
  );
}

function fileSha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function treeSha256(root: string): string {
  const hash = createHash("sha256");
  const visit = (path: string) => {
    const entries = readdirSync(path).sort();
    for (const name of entries) {
      if (name === "node_modules" || name === ".git") continue;
      const absolute = join(path, name);
      const stat = lstatSync(absolute);
      const key = relative(root, absolute).replaceAll("\\", "/");
      if (stat.isDirectory()) {
        hash.update(`d:${key}\0`);
        visit(absolute);
      } else if (stat.isFile()) {
        hash.update(`f:${key}\0${fileSha256(absolute)}\0`);
      } else if (stat.isSymbolicLink()) {
        throw new PluginPackageError("SYMLINK_NOT_SUPPORTED", `插件包包含不支持的符号链接：${key}`);
      }
    }
  };
  visit(root);
  return hash.digest("hex");
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
