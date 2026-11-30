/**
 * Tool argument coercion and JSON repair.
 *
 * Models routinely emit `"timeout": "30"`, wrap JSON in ```json fences, add a
 * trailing comma, or use single quotes. Before Wave 7 the runtime rejected
 * those calls outright. This module repairs the common cases once and coerces
 * primitive strings against the tool schema, so a fixable mistake does not cost
 * a turn.
 */

export interface CoercionResult {
  value: unknown;
  changed: boolean;
  issues: string[];
}

type Schema = Record<string, unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Repair a JSON-looking string. Returns the original text when nothing changed,
 * so callers can detect a no-op.
 */
export function repairToolArgumentsJson(raw: string): string {
  let text = raw.trim();
  if (!text) return raw;

  // Strip markdown fences and prose around the object.
  const fence = text.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  if (fence?.[1]) text = fence[1].trim();
  if (!text.startsWith("{") && !text.startsWith("[")) {
    const start = text.indexOf("{");
    const startArray = text.indexOf("[");
    const candidate = startArray >= 0 && (start < 0 || startArray < start) ? startArray : start;
    if (candidate >= 0) {
      const end = text.lastIndexOf(text[candidate] === "{" ? "}" : "]");
      if (end > candidate) text = text.slice(candidate, end + 1);
    }
  }

  // Normalise smart quotes and single-quoted strings with a conservative scan:
  // only rewrite quotes that wrap a JSON key or a simple value.
  text = text
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/,\s*([}\]])/g, "$1")
    .replace(/([{,]\s*)'([^'\\]+)'(\s*:)/g, '$1"$2"$3')
    .replace(/(:\s*)'([^'\\]*)'/g, '$1"$2"')
    .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*:)/g, '$1"$2"$3');

  // Escape raw newlines inside string values.
  let result = "";
  let inString = false;
  let escaped = false;
  for (const char of text) {
    if (inString && char === "\n") {
      result += "\\n";
      continue;
    }
    if (char === '"' && !escaped) inString = !inString;
    escaped = char === "\\" && !escaped;
    if (char !== "\\") escaped = false;
    result += char;
  }
  return result;
}

/** Parse a raw argument string, repairing once before giving up. */
export function parseToolArguments(raw: string, schema?: unknown): { ok: true; value: Record<string, unknown>; repaired: boolean } | { ok: false; error: string } {
  const attempts: Array<{ text: string; repaired: boolean }> = [{ text: raw, repaired: false }];
  const repairedText = repairToolArgumentsJson(raw);
  if (repairedText !== raw) attempts.push({ text: repairedText, repaired: true });
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt.text);
      if (!isRecord(parsed)) return { ok: false, error: "tool arguments must be a JSON object" };
      const coerced = coerceToolArguments(schema, parsed);
      return { ok: true, value: coerced.value as Record<string, unknown>, repaired: attempt.repaired || coerced.changed };
    } catch {
      // try the next attempt
    }
  }
  return { ok: false, error: "tool arguments are not valid JSON" };
}

/**
 * Coerce a value against a JSON-schema-like description. The runtime's tool
 * schemas are plain objects with `type`, `properties`, `items`, `enum` and
 * `anyOf`/`oneOf`; unknown keywords are ignored.
 */
export function coerceToolArguments(schema: unknown, value: unknown): CoercionResult {
  const issues: string[] = [];
  const result = coerceValue(schema, value, "$", issues);
  return { value: result.value, changed: result.changed, issues };
}

function coerceValue(schema: unknown, value: unknown, path: string, issues: string[]): { value: unknown; changed: boolean } {
  if (!isRecord(schema)) return { value, changed: false };
  const schemaRecord = schema as Schema;

  if (Array.isArray(schemaRecord.anyOf) || Array.isArray(schemaRecord.oneOf)) {
    const branches = (schemaRecord.anyOf ?? schemaRecord.oneOf) as unknown[];
    for (const branch of branches) {
      const attempt = coerceValue(branch, value, path, []);
      if (attempt.value !== undefined && (attempt.changed || matchesType(branch, attempt.value))) {
        return attempt;
      }
    }
    return { value, changed: false };
  }

  const type = typeof schemaRecord.type === "string" ? schemaRecord.type : Array.isArray(schemaRecord.type) ? "" : "";
  if (type === "object" && isRecord(value)) {
    const properties = isRecord(schemaRecord.properties) ? schemaRecord.properties : {};
    let changed = false;
    const output: Record<string, unknown> = { ...value };
    for (const [key, childSchema] of Object.entries(properties)) {
      if (!(key in output)) continue;
      const child = coerceValue(childSchema, output[key], `${path}.${key}`, issues);
      if (child.changed) {
        output[key] = child.value;
        changed = true;
      }
    }
    return { value: output, changed };
  }
  if (type === "array" && Array.isArray(value)) {
    const items = schemaRecord.items;
    let changed = false;
    const output = value.map((item, index) => {
      const child = coerceValue(items, item, `${path}[${index}]`, issues);
      if (child.changed) changed = true;
      return child.value;
    });
    return { value: output, changed };
  }
  if (type === "string") {
    if (typeof value === "string") {
      const enumValues = Array.isArray(schemaRecord.enum) ? schemaRecord.enum.filter((item): item is string => typeof item === "string") : [];
      if (enumValues.length > 0 && !enumValues.includes(value)) {
        const match = enumValues.find((item) => item.toLowerCase() === value.toLowerCase());
        if (match) return { value: match, changed: true };
      }
      return { value, changed: false };
    }
    if (typeof value === "number" || typeof value === "boolean") return { value: String(value), changed: true };
    return { value, changed: false };
  }
  if (type === "number" || type === "integer") {
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
      const parsed = Number(value);
      if (type === "integer" && !Number.isInteger(parsed)) {
        issues.push(`${path}: expected an integer`);
        return { value, changed: false };
      }
      return { value: parsed, changed: true };
    }
    if (typeof value === "boolean") return { value: value ? 1 : 0, changed: true };
    return { value, changed: false };
  }
  if (type === "boolean") {
    if (typeof value === "string") {
      const lowered = value.trim().toLowerCase();
      if (["true", "1", "yes", "on"].includes(lowered)) return { value: true, changed: true };
      if (["false", "0", "no", "off"].includes(lowered)) return { value: false, changed: true };
    }
    if (typeof value === "number" && (value === 0 || value === 1)) return { value: value === 1, changed: true };
    return { value, changed: false };
  }
  if (type === "object" && typeof value === "string") {
    // A nested object that arrived as a JSON string, e.g. browser actions.
    try {
      const parsed = JSON.parse(value);
      if (isRecord(parsed)) return { value: coerceValue(schema, parsed, path, issues).value, changed: true };
    } catch {
      return { value, changed: false };
    }
  }
  if (type === "array" && typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return { value: coerceValue(schema, parsed, path, issues).value, changed: true };
    } catch {
      return { value, changed: false };
    }
  }
  return { value, changed: false };
}

function matchesType(schema: unknown, value: unknown): boolean {
  if (!isRecord(schema)) return false;
  const type = schema.type;
  if (type === "object") return isRecord(value);
  if (type === "array") return Array.isArray(value);
  if (type === "string") return typeof value === "string";
  if (type === "number" || type === "integer") return typeof value === "number";
  if (type === "boolean") return typeof value === "boolean";
  return false;
}
