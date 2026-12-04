import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

export class HearthTempDirError extends Error {
  readonly code = "HEARTH_TEMP_DIR_UNAVAILABLE";
  readonly tempDir: string;

  constructor(tempDir: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`临时目录不可用：${tempDir}。${reason}`);
    this.name = "HearthTempDirError";
    this.tempDir = tempDir;
    this.cause = cause;
  }
}

/** Resolve the scratch directory shared by every task process. */
export function hearthTempDir(): string {
  const override = process.env.HEARTH_TEMP_DIR?.trim();
  const dir = override ? resolve(override) : tmpdir();
  try {
    mkdirSync(dir, { recursive: true });
  } catch (cause) {
    throw new HearthTempDirError(dir, cause);
  }
  return dir;
}
