export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogRecord {
  time: string;
  level: LogLevel;
  event: string;
  traceId: string | null;
  fields: Record<string, unknown>;
}

export interface LoggerOptions {
  sink?: (line: string) => void;
  clock?: () => Date;
  traceId?: () => string | null;
  bindings?: Record<string, unknown>;
}

const SECRET_KEY = /authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|cookie|credential/i;
const SECRET_VALUE = [
  /\bBearer\s+\S+/i,
  /\bsk-[A-Za-z0-9_-]{12,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bgho_[A-Za-z0-9]{20,}\b/
];

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[depth]";
  if (typeof value === "string") {
    return SECRET_VALUE.some((pattern) => pattern.test(value)) ? "[redacted]" : value;
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (value instanceof Error) {
    return { name: value.name, message: redact(value.message, depth + 1), ...(value.stack ? { stack: value.stack } : {}) };
  }
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      output[key] = SECRET_KEY.test(key) ? "[redacted]" : redact(item, depth + 1);
    }
    return output;
  }
  return value;
}

export class StructuredLogger {
  private readonly sink: (line: string) => void;
  private readonly clock: () => Date;
  private readonly traceId: () => string | null;
  private readonly bindings: Record<string, unknown>;

  constructor(options: LoggerOptions = {}) {
    this.sink = options.sink ?? ((line) => process.stdout.write(`${line}\n`));
    this.clock = options.clock ?? (() => new Date());
    this.traceId = options.traceId ?? (() => null);
    this.bindings = options.bindings ?? {};
  }

  child(bindings: Record<string, unknown>): StructuredLogger {
    return new StructuredLogger({
      sink: this.sink,
      clock: this.clock,
      traceId: this.traceId,
      bindings: { ...this.bindings, ...bindings }
    });
  }

  private write(level: LogLevel, event: string, fields: Record<string, unknown>, message?: string): void {
    const record: LogRecord = {
      time: this.clock().toISOString(),
      level,
      event,
      traceId: this.traceId(),
      fields: redact({ ...this.bindings, ...fields, ...(message ? { message } : {}) }) as Record<string, unknown>
    };
    this.sink(JSON.stringify(record));
  }

  debug(event: string, fields: Record<string, unknown> = {}): void {
    this.write("debug", event, fields);
  }

  info(event: string, fields: Record<string, unknown> = {}): void {
    this.write("info", event, fields);
  }

  warn(event: string, fields: Record<string, unknown> = {}): void {
    this.write("warn", event, fields);
  }

  error(event: string, error: unknown, fields: Record<string, unknown> = {}): void {
    this.write("error", event, fields, error instanceof Error ? error.message : String(error));
  }
}
