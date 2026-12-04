import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ArtifactRecord, TaskRecord, TaskVerificationSpec } from "@hearth/core";
import {
  defaultCommandRunner,
  runVerificationSpec,
  validateVerificationSpec,
  type VerificationResult,
  type VerificationSpec,
  type VerificationUnit
} from "../evidence/verification.ts";

const TEXT_EXTENSIONS = /\.(md|markdown|txt|log|html|htm)$/i;
const JSON_EXTENSIONS = /\.json$/i;
const CSV_EXTENSIONS = /\.csv$/i;
const BINARY_MIN_BYTES = /\.(png|jpe?g|gif|webp|pdf|docx|xlsx|pptx|zip)$/i;

function normalizedExtension(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? "" : path.slice(dot).toLowerCase();
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (quoted) {
      if (char === "\"" && line[index + 1] === "\"") {
        cell += "\"";
        index += 1;
      } else if (char === "\"") {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === "\"") {
      quoted = true;
    } else if (char === ",") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += char;
    }
  }
  cells.push(cell.trim());
  return cells;
}

function csvHeader(path: string): string[] {
  if (!existsSync(path)) return [];
  const firstLine = readFileSync(path, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)[0] ?? "";
  return firstLine ? parseCsvLine(firstLine).map((cell) => cell.replace(/^"|"$/g, "").trim()) : [];
}

function uniqueColumns(header: string[]): string[] {
  return header.filter((column) => {
    const name = column.trim();
    if (!name) return false;
    if (/(手机|电话|邮箱|email|name|名称|地址|备注)/i.test(name)) return false;
    return /(?:^id$|_id$|uuid|sku|^code$|编号|单号|订单号|工号|学号|^no$|序号)/i.test(name);
  });
}

function unitBase(path: string, type: VerificationUnit["type"]): Record<string, unknown> {
  return { id: `${type}:${path}`, type, path };
}

export function buildTaskVerificationSpec(
  task: TaskRecord,
  expectedOutputs: string[],
  outDir: string
): VerificationSpec | null {
  if (task.verification) {
    const checked = validateVerificationSpec(task.verification);
    return checked.ok ? checked.spec : null;
  }
  const units: VerificationUnit[] = [];
  for (const relativePath of expectedOutputs) {
    units.push({
      ...unitBase(relativePath, "artifact"),
      relativePath,
      minBytes: BINARY_MIN_BYTES.test(relativePath) ? 256 : 1
    } as VerificationUnit);

    if (TEXT_EXTENSIONS.test(relativePath)) {
      units.push({
        ...unitBase(relativePath, "text_contains"),
        pattern: "\\S",
        flags: "m"
      } as VerificationUnit);
    }
    if (JSON_EXTENSIONS.test(relativePath)) {
      units.push({
        ...unitBase(relativePath, "json"),
        path: relativePath,
        ...(relativePath.endsWith("pr-preview.json") ? { requiredKeys: ["title", "body"] } : {})
      } as VerificationUnit);
    }
    if (CSV_EXTENSIONS.test(relativePath)) {
      const header = csvHeader(join(outDir, relativePath));
      const unique = uniqueColumns(header);
      units.push({
        ...unitBase(relativePath, "csv"),
        path: relativePath,
        minRows: 1,
        ...(unique.length > 0 ? { unique } : {})
      } as VerificationUnit);
    }
  }
  if (units.length === 0) return null;
  return {
    schemaVersion: 1,
    id: `task.${task.id}.auto`,
    title: "Automatic artifact acceptance",
    mode: "production",
    units,
    aggregate: { mode: "all" }
  };
}

export interface TaskAcceptanceResult {
  issues: string[];
  result: VerificationResult | null;
  specId: string | null;
}

/**
 * Runs the task's acceptance spec. A declared spec is authoritative; otherwise
 * a conservative spec is derived from expected outputs so a "completed" task
 * has at least structural checks for every artifact it claims to deliver.
 */
export async function verifyTaskDelivery(
  task: TaskRecord,
  outDir: string,
  expectedOutputs: string[],
  artifacts: ArtifactRecord[]
): Promise<TaskAcceptanceResult> {
  if (task.verification) {
    const checked = validateVerificationSpec(task.verification);
    if (!checked.ok) {
      return {
        issues: [`验收规格无效：${checked.errors.join("；")}`],
        result: null,
        specId: null
      };
    }
  }
  const spec = buildTaskVerificationSpec(task, expectedOutputs, outDir);  if (!spec) return { issues: [], result: null, specId: null };
  const result = await runVerificationSpec(spec, {
    workspaceRoot: outDir,
    outDir,
    artifacts,
    runCommand: defaultCommandRunner,
    now: () => new Date()
  });
  if (result.verdict === "pass") return { issues: [], result, specId: spec.id };
  const failures = result.units
    .filter((unit) => unit.status === "fail" || unit.status === "inconclusive")
    .map((unit) => `验收未通过：${unit.reason}`);
  return {
    issues: failures.length > 0 ? failures : [`验收未通过：${spec.id}`],
    result,
    specId: spec.id
  };
}
