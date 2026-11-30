import { afterEach, describe, expect, it, vi } from "vitest";
import { getResourcePressure, resetResourcePressureCache } from "./resource-pressure.ts";

const original = {
  enabled: process.env.HEARTH_BACKPRESSURE_ENABLED,
  cpu: process.env.HEARTH_CPU_PRESSURE_PERCENT,
  gpu: process.env.HEARTH_GPU_PRESSURE_PERCENT,
  cache: process.env.HEARTH_BACKPRESSURE_CACHE_MS
};

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  restore("HEARTH_BACKPRESSURE_ENABLED", original.enabled);
  restore("HEARTH_CPU_PRESSURE_PERCENT", original.cpu);
  restore("HEARTH_GPU_PRESSURE_PERCENT", original.gpu);
  restore("HEARTH_BACKPRESSURE_CACHE_MS", original.cache);
  resetResourcePressureCache();
  vi.useRealTimers();
});

describe("resource pressure", () => {
  it("is opt-in and never samples the CPU by default", async () => {
    delete process.env.HEARTH_BACKPRESSURE_ENABLED;
    // A default-on sampler uses setTimeout; fake timers would hang the scheduler.
    vi.useFakeTimers();
    const pressure = await getResourcePressure();
    expect(pressure).toEqual({ pressured: false, reasons: [], cpuPercent: null, gpuPercent: null });
  });

  it("honors an explicit disable even when thresholds are zero", async () => {
    process.env.HEARTH_BACKPRESSURE_ENABLED = "0";
    process.env.HEARTH_CPU_PRESSURE_PERCENT = "0";
    const pressure = await getResourcePressure();
    expect(pressure.pressured).toBe(false);
    expect(pressure.reasons).toEqual([]);
  });

  it("does not signal pressure below the configured threshold", async () => {
    process.env.HEARTH_BACKPRESSURE_ENABLED = "1";
    process.env.HEARTH_CPU_PRESSURE_PERCENT = "101";
    process.env.HEARTH_GPU_PRESSURE_PERCENT = "101";
    process.env.HEARTH_BACKPRESSURE_CACHE_MS = "0";
    const pressure = await getResourcePressure();
    expect(pressure.pressured).toBe(false);
  });
});
