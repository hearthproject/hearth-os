import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ResourcePressure {
  pressured: boolean;
  reasons: string[];
  cpuPercent: number | null;
  gpuPercent: number | null;
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

async function sampleCpuPercent(sampleMs = 250): Promise<number | null> {
  const a = os.cpus();
  await new Promise((r) => setTimeout(r, sampleMs));
  const b = os.cpus();
  if (a.length === 0 || a.length !== b.length) return null;
  let idle = 0;
  let total = 0;
  for (let i = 0; i < a.length; i++) {
    const aTimes = a[i]!.times;
    const bTimes = b[i]!.times;
    const idleDelta = bTimes.idle - aTimes.idle;
    const totalDelta =
      (bTimes.user - aTimes.user) +
      (bTimes.nice - aTimes.nice) +
      (bTimes.sys - aTimes.sys) +
      (bTimes.irq - aTimes.irq) +
      idleDelta;
    idle += idleDelta;
    total += totalDelta;
  }
  if (total <= 0) return null;
  return ((total - idle) / total) * 100;
}

async function sampleGpuPercent(): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      "nvidia-smi",
      ["--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
      { timeout: 1500, windowsHide: true }
    );
    const line = stdout.trim().split(/\r?\n/)[0]?.trim();
    if (!line) return null;
    const [usedRaw, totalRaw] = line.split(",").map((s) => Number(s.trim()));
    if (usedRaw === undefined || totalRaw === undefined || !Number.isFinite(usedRaw) || !Number.isFinite(totalRaw) || totalRaw <= 0) return null;
    return (usedRaw / totalRaw) * 100;
  } catch {
    return null;
  }
}

let lastCheckAt = 0;
let lastResult: ResourcePressure | null = null;

/** Test/ops hook: drop the cached sample so the next call re-reads env and CPU. */
export function resetResourcePressureCache(): void {
  lastCheckAt = 0;
  lastResult = null;
}

export async function getResourcePressure(): Promise<ResourcePressure> {
  const cacheMs = envNumber("HEARTH_BACKPRESSURE_CACHE_MS", 5000);
  const now = Date.now();
  if (lastResult && now - lastCheckAt < cacheMs) return lastResult;

  // Opt-in: a 250 ms CPU sample blocks the scheduler loop and hangs any test
  // that runs on fake timers. Default off keeps normal runs and CI unthrottled.
  const enabled = process.env.HEARTH_BACKPRESSURE_ENABLED === "1";
  if (!enabled) {
    lastResult = { pressured: false, reasons: [], cpuPercent: null, gpuPercent: null };
    lastCheckAt = now;
    return lastResult;
  }

  const cpuThreshold = envNumber("HEARTH_CPU_PRESSURE_PERCENT", 90);
  const gpuThreshold = envNumber("HEARTH_GPU_PRESSURE_PERCENT", 85);
  const [cpuPercent, gpuPercent] = await Promise.all([sampleCpuPercent(), sampleGpuPercent()]);

  const reasons: string[] = [];
  if (cpuPercent !== null && cpuPercent >= cpuThreshold) {
    reasons.push(`CPU ${cpuPercent.toFixed(1)}% >= ${cpuThreshold}%`);
  }
  if (gpuPercent !== null && gpuPercent >= gpuThreshold) {
    reasons.push(`GPU 显存 ${gpuPercent.toFixed(1)}% >= ${gpuThreshold}%`);
  }

  lastResult = { pressured: reasons.length > 0, reasons, cpuPercent, gpuPercent };
  lastCheckAt = now;
  return lastResult;
}
