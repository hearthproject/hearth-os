import { pluginDiagnostic } from "@hearth/plugin-api";

/**
 * Ordered application shutdown. *
 * The host must stop admitting work before it stops doing work: otherwise a
 * request that arrives while triggers are frozen can create a task that nobody
 * will ever run. The phases below are therefore strictly ordered and each one
 * is only entered after the previous one completed (or was recorded as
 * unknown). `beginShutdown` is idempotent so a signal storm cannot run the
 * teardown twice.
 */

export type ShutdownPhase =  | "running"
  | "stop-accepting-work"
  | "freeze-triggers"
  | "drain-task-generations"
  | "dispose-generations"
  | "closed"
  | "failed";

export interface ShutdownFailureV1 {
  phase: ShutdownPhase;
  message: string;
}

export interface ShutdownReportV1 {
  reason: string;
  phase: ShutdownPhase;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  timedOutPhases: ShutdownPhase[];
  failures: ShutdownFailureV1[];
  /** Work whose outcome could not be proven before the deadline. */
  unknownWork: string[];
}

export interface ShutdownHooksV1 {
  /** Stop scheduling new runs. */
  freezeTriggers?: () => void | Promise<void>;
  /** Wait for in-flight task generations, or abort them at the deadline. */
  drainTaskGenerations?: (deadline: number) => void | Promise<void>;
  /** Release plugin generations in LIFO order. */
  disposeGenerations?: () => void | Promise<void>;
  /** Close database handles and other terminal resources. */
  closeResources?: () => void | Promise<void>;
}

export interface ShutdownOptionsV1 {
  hooks: ShutdownHooksV1;
  /** Per-phase budget. */
  phaseTimeoutMs?: number;
  now?: () => Date;
  onDiagnostic?: (diagnostic: { code: string; phase: ShutdownPhase; message: string }) => void;
}

export class ShutdownCoordinator {
  phase: ShutdownPhase = "running";
  acceptingWork = true;

  private readonly hooks: ShutdownHooksV1;
  private readonly phaseTimeoutMs: number;
  private readonly now: () => Date;
  private readonly onDiagnostic?: ShutdownOptionsV1["onDiagnostic"];
  private promise: Promise<ShutdownReportV1> | null = null;
  private report: ShutdownReportV1 | null = null;

  constructor(options: ShutdownOptionsV1) {
    this.hooks = options.hooks;
    this.phaseTimeoutMs = Math.max(1, options.phaseTimeoutMs ?? 15_000);
    this.now = options.now ?? (() => new Date());
    this.onDiagnostic = options.onDiagnostic;
  }

  /** True while the host may still create tasks, runs or approvals. */
  acceptsWork(): boolean {
    return this.acceptingWork;
  }

  /** Stop admitting new work. Safe to call repeatedly. */
  stopAcceptingWork(): void {
    if (!this.acceptingWork) return;
    this.acceptingWork = false;
    if (this.phase === "running") this.phase = "stop-accepting-work";
  }

  snapshot(): ShutdownReportV1 | null {
    return this.report;
  }

  /**
   * Run the whole teardown once. Subsequent calls return the same promise.
   */
  beginShutdown(reason = "server-close"): Promise<ShutdownReportV1> {
    if (this.promise) return this.promise;
    this.stopAcceptingWork();
    const startedAt = this.now().toISOString();
    const started = Date.now();
    this.promise = this.run(reason, startedAt, started).then((report) => {
      this.report = report;
      return report;
    });
    return this.promise;
  }

  private async run(reason: string, startedAt: string, started: number): Promise<ShutdownReportV1> {
    const failures: ShutdownFailureV1[] = [];
    const timedOutPhases: ShutdownPhase[] = [];
    const unknownWork: string[] = [];

    const phases: Array<{ phase: ShutdownPhase; hook: ((deadline: number) => void | Promise<void>) | undefined }> = [
      { phase: "stop-accepting-work", hook: undefined },
      { phase: "freeze-triggers", hook: this.hooks.freezeTriggers },
      { phase: "drain-task-generations", hook: this.hooks.drainTaskGenerations },
      { phase: "dispose-generations", hook: this.hooks.disposeGenerations },
      { phase: "closed", hook: this.hooks.closeResources }
    ];

    for (const entry of phases) {
      this.phase = entry.phase;
      if (!entry.hook) continue;
      const deadline = Date.now() + this.phaseTimeoutMs;
      try {
        const outcome = await withDeadline(entry.hook(deadline), this.phaseTimeoutMs);
        if (outcome === "timeout") {
          timedOutPhases.push(entry.phase);
          unknownWork.push(`${entry.phase}:${reason}`);
          this.emit("SHUTDOWN_PHASE_TIMEOUT", entry.phase, `关闭阶段 ${entry.phase} 在 ${this.phaseTimeoutMs}ms 内未完成`);
        }
      } catch (error) {
        failures.push({ phase: entry.phase, message: error instanceof Error ? error.message : String(error) });
        this.emit("SHUTDOWN_PHASE_FAILED", entry.phase, `关闭阶段 ${entry.phase} 失败：${failures.at(-1)!.message}`);
      }
      void deadline;
    }

    this.phase = failures.length > 0 && timedOutPhases.length > 0 ? "failed" : "closed";
    const finishedAt = this.now().toISOString();
    return {
      reason,
      phase: this.phase,
      startedAt,
      finishedAt,
      durationMs: Date.now() - started,
      timedOutPhases,
      failures,
      unknownWork
    };
  }

  private emit(code: string, phase: ShutdownPhase, message: string): void {
    this.onDiagnostic?.({ code, phase, message });
  }
}

function withDeadline(work: void | Promise<void>, timeoutMs: number): Promise<"done" | "timeout"> {  const value = Promise.resolve(work).then(() => "done" as const);
  if (!Number.isFinite(timeoutMs)) return value;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([value, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

declare module "fastify" {
  interface FastifyInstance {
    shutdown: ShutdownCoordinator;
  }
}

export interface ShutdownDiagnosticSinkV1 {
  generationId: string;
  audit: {
    record(input: { eventType: string; pluginId: string | null; payload: Record<string, unknown> }): void;
  };
  listeners: Iterable<(diagnostic: import("@hearth/plugin-api").PluginDiagnosticV1) => void>;
}

/** Record a shutdown-phase diagnostic so the UI can explain an incomplete teardown. */
export function recordShutdownDiagnostic(
  sink: ShutdownDiagnosticSinkV1,
  event: { code: string; phase: string; message: string }
): void {
  const diagnostic = pluginDiagnostic({
    code: event.code,
    severity: "error",
    pluginId: null,
    generationId: sink.generationId,
    stage: "shutdown",
    message: event.message,
    details: { phase: event.phase },
    repairAction: null,
    nextStep: "查看关闭阶段日志；未完成的工作会在下次启动时按恢复流程对账"
  });
  sink.audit.record({
    eventType: "plugin.shutdown.diagnostic",
    pluginId: null,
    payload: { code: event.code, phase: event.phase, message: event.message }
  });
  for (const listener of sink.listeners) listener(diagnostic);
}
