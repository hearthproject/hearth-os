/**
 * Wave 8 / OS-806: explicit scheduler state machine.
 *
 * The scheduler historically encoded lifecycle transitions in scattered
 * branches. This module keeps the legal transition matrix in one pure place
 * so the run loop can reject impossible transitions instead of silently
 * overwriting a terminal task.
 */

export type RunPhase =
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_input"
  | "paused"
  | "retrying"
  | "handoff"
  | "completed"
  | "failed"
  | "cancelled";

export type RunEvent =
  | { type: "start" }
  | { type: "wait"; reason: "approval" | "input" }
  | { type: "resume" }
  | { type: "retry" }
  | { type: "handoff" }
  | { type: "finish" }
  | { type: "fail" }
  | { type: "cancel" }
  | { type: "pause" };

export class InvalidRunTransitionError extends Error {
  readonly from: RunPhase;
  readonly event: RunEvent["type"];

  constructor(from: RunPhase, event: RunEvent["type"]) {
    super(`illegal scheduler transition: ${from} --${event}-->`);
    this.name = "InvalidRunTransitionError";
    this.from = from;
    this.event = event;
  }
}

const TRANSITIONS: Record<RunPhase, Partial<Record<RunEvent["type"], RunPhase>>> = {
  queued: { start: "running", cancel: "cancelled" },
  running: {
    wait: "waiting_approval",
    pause: "paused",
    retry: "retrying",
    handoff: "handoff",
    finish: "completed",
    fail: "failed",
    cancel: "cancelled"
  },
  waiting_approval: { resume: "running", cancel: "cancelled", fail: "failed", pause: "paused" },
  waiting_input: { resume: "running", cancel: "cancelled", fail: "failed", pause: "paused" },
  paused: { resume: "running", cancel: "cancelled" },
  retrying: { start: "running", fail: "failed", cancel: "cancelled" },
  handoff: { resume: "running", fail: "failed", cancel: "cancelled" },
  completed: {},
  failed: {},
  cancelled: {}
};

export function isTerminalPhase(phase: RunPhase): boolean {
  return phase === "completed" || phase === "failed" || phase === "cancelled";
}

/**
 * Resolve the next phase. `wait` distinguishes approval from input so the UI
 * can keep showing the right banner without a second state variable.
 */
export function nextRunPhase(current: RunPhase, event: RunEvent): RunPhase {
  if (event.type === "wait" && current === "running") {
    return event.reason === "input" ? "waiting_input" : "waiting_approval";
  }
  const next = TRANSITIONS[current][event.type];
  if (!next) throw new InvalidRunTransitionError(current, event.type);
  return next;
}

export function assertRunPhase(current: RunPhase, event: RunEvent): RunPhase {
  return nextRunPhase(current, event);
}
