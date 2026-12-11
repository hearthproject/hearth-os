import { describe, expect, it } from "vitest";
import { ShutdownCoordinator } from "./shutdown.ts";

describe("ShutdownCoordinator", () => {
  it("runs the phases in order and stops accepting work first", async () => {
    const events: string[] = [];
    const coordinator = new ShutdownCoordinator({
      hooks: {
        freezeTriggers: () => { events.push("freeze"); },
        drainTaskGenerations: () => { events.push("drain"); },
        disposeGenerations: () => { events.push("dispose"); },
        closeResources: () => { events.push("close"); }
      }
    });
    expect(coordinator.acceptsWork()).toBe(true);
    const report = await coordinator.beginShutdown("test");
    expect(events).toEqual(["freeze", "drain", "dispose", "close"]);
    expect(report.failures).toEqual([]);
    expect(coordinator.acceptsWork()).toBe(false);
    expect(report.phase).toBe("closed");
  });

  it("is idempotent under concurrent calls", async () => {
    let runs = 0;
    const coordinator = new ShutdownCoordinator({
      hooks: { closeResources: () => { runs += 1; } }
    });
    const [first, second] = await Promise.all([
      coordinator.beginShutdown("a"),
      coordinator.beginShutdown("b")
    ]);
    expect(runs).toBe(1);
    expect(first).toBe(second);
  });

  it("aggregates a failing phase and still releases the rest", async () => {
    const events: string[] = [];
    const diagnostics: string[] = [];
    const coordinator = new ShutdownCoordinator({
      hooks: {
        freezeTriggers: () => { throw new Error("trigger jam"); },
        drainTaskGenerations: () => { events.push("drain"); },
        disposeGenerations: () => { events.push("dispose"); }
      },
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic.code)
    });
    const report = await coordinator.beginShutdown("test");
    expect(events).toEqual(["drain", "dispose"]);
    expect(report.failures).toEqual([{ phase: "freeze-triggers", message: "trigger jam" }]);
    expect(diagnostics).toContain("SHUTDOWN_PHASE_FAILED");
  });

  it("records an unproven drain as unknown instead of hanging forever", async () => {
    const events: string[] = [];
    const coordinator = new ShutdownCoordinator({
      phaseTimeoutMs: 20,
      hooks: {
        drainTaskGenerations: () => new Promise<void>(() => undefined),
        disposeGenerations: () => { events.push("dispose"); }
      }
    });
    const report = await coordinator.beginShutdown("deadline");
    expect(events).toEqual(["dispose"]);
    expect(report.timedOutPhases).toEqual(["drain-task-generations"]);
    expect(report.unknownWork).toEqual([expect.stringContaining("drain-task-generations")]);
    expect(report.phase).toBe("closed");
  });

  it("keeps accepting work until shutdown actually starts", () => {
    const coordinator = new ShutdownCoordinator({ hooks: {} });
    expect(coordinator.acceptsWork()).toBe(true);
    coordinator.stopAcceptingWork();
    expect(coordinator.acceptsWork()).toBe(false);
  });
});
