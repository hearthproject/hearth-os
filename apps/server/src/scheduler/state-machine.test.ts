import { describe, expect, it } from "vitest";
import {
  InvalidRunTransitionError,
  isTerminalPhase,
  nextRunPhase,
  type RunPhase
} from "./state-machine.ts";

describe("scheduler state machine", () => {
  it("drives the happy path from queued to completed", () => {
    let phase: RunPhase = "queued";
    phase = nextRunPhase(phase, { type: "start" });
    expect(phase).toBe("running");
    phase = nextRunPhase(phase, { type: "finish" });
    expect(phase).toBe("completed");
    expect(isTerminalPhase(phase)).toBe(true);
  });

  it("separates approval waits from input waits and resumes both", () => {
    expect(nextRunPhase("running", { type: "wait", reason: "approval" })).toBe("waiting_approval");
    expect(nextRunPhase("running", { type: "wait", reason: "input" })).toBe("waiting_input");
    expect(nextRunPhase("waiting_approval", { type: "resume" })).toBe("running");
    expect(nextRunPhase("waiting_input", { type: "resume" })).toBe("running");
  });

  it("allows pause and resume without losing the run", () => {
    expect(nextRunPhase("running", { type: "pause" })).toBe("paused");
    expect(nextRunPhase("paused", { type: "resume" })).toBe("running");
  });

  it("supports retry and handoff loops", () => {
    expect(nextRunPhase("running", { type: "retry" })).toBe("retrying");
    expect(nextRunPhase("retrying", { type: "start" })).toBe("running");
    expect(nextRunPhase("running", { type: "handoff" })).toBe("handoff");
    expect(nextRunPhase("handoff", { type: "resume" })).toBe("running");
  });

  it("rejects transitions out of terminal states", () => {
    for (const phase of ["completed", "failed", "cancelled"] as const) {
      expect(() => nextRunPhase(phase, { type: "start" })).toThrow(InvalidRunTransitionError);
      expect(() => nextRunPhase(phase, { type: "cancel" })).toThrow(InvalidRunTransitionError);
    }
  });

  it("rejects skipping the queue and double starts", () => {
    expect(() => nextRunPhase("queued", { type: "finish" })).toThrow(InvalidRunTransitionError);
    expect(() => nextRunPhase("running", { type: "start" })).toThrow(InvalidRunTransitionError);
  });

  it("lets a waiting run be cancelled", () => {
    expect(nextRunPhase("waiting_approval", { type: "cancel" })).toBe("cancelled");
    expect(nextRunPhase("waiting_input", { type: "cancel" })).toBe("cancelled");
  });
});
