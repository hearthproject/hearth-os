import { AsyncLocalStorage } from "node:async_hooks";
import {
  context as contextApi,
  trace,
  SpanStatusCode,
  ROOT_CONTEXT,
  type Attributes,
  type Context,
  type ContextManager,
  type Span
} from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";

/**
 * Minimal async-local context manager so nested `startActiveSpan` calls keep a
 * parent/child relation without pulling in a platform-specific OTel package.
 */
class AsyncLocalContextManager implements ContextManager {
  private readonly storage = new AsyncLocalStorage<Context>();

  active(): Context {
    return this.storage.getStore() ?? ROOT_CONTEXT;
  }

  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
    target: Context,
    fn: F,
    thisArg?: ThisParameterType<F>,
    ...args: A
  ): ReturnType<F> {
    return this.storage.run(target, () => fn.apply(thisArg, args));
  }

  bind<T>(target: Context, value: T): T {
    return value;
  }

  enable(): this {
    return this;
  }

  disable(): this {
    return this;
  }
}

let contextManagerInstalled = false;

function ensureContextManager(): void {
  if (contextManagerInstalled) return;
  contextManagerInstalled = contextApi.setGlobalContextManager(new AsyncLocalContextManager());
}

export interface TraceNode {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  startTime: string;
  durationMs: number;
  status: "ok" | "error";
  attributes: Record<string, string | number | boolean>;
  children: TraceNode[];
}

export interface TraceSummary {
  spans: number;
  traces: number;
  errorSpans: number;
  errorRate: number;
  p50DurationMs: number;
  p95DurationMs: number;
  recent: Array<{ traceId: string; root: string; startTime: string; durationMs: number; spanCount: number }>;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function plainAttributes(attributes: Attributes | undefined): Record<string, string | number | boolean> {
  const output: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") output[key] = value;
  }
  return output;
}

export class ObservabilityService {
  private readonly provider: TracerProvider;
  private readonly exporter: InMemorySpanExporter;
  private readonly tracer: ReturnType<TracerProvider["getTracer"]>;

  constructor(serviceName = "hearth-os") {
    ensureContextManager();
    this.exporter = new InMemorySpanExporter();
    this.provider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: this.exporter })]
    });
    this.tracer = this.provider.getTracer(serviceName);
  }

  currentTraceId(): string | null {
    return trace.getSpan(contextApi.active())?.spanContext().traceId ?? null;
  }

  /** Starts a child span explicitly; callers must end it. */
  startSpan(name: string, attributes: Attributes = {}, parent?: Span): Span {
    const parentContext = parent ? trace.setSpan(contextApi.active(), parent) : contextApi.active();
    return this.tracer.startSpan(name, { attributes }, parentContext);
  }

  endSpan(span: Span, error?: unknown): void {
    if (error !== undefined) {
      span.recordException(error instanceof Error ? error : String(error));
      span.setStatus({ code: SpanStatusCode.ERROR });
    } else {
      span.setStatus({ code: SpanStatusCode.OK });
    }
    span.end();
  }

  async withSpan<T>(name: string, attributes: Attributes, fn: (span: Span) => Promise<T> | T): Promise<T> {
    return this.tracer.startActiveSpan(name, { attributes }, async (span) => {
      try {
        const result = await fn(span);
        span.setStatus({ code: SpanStatusCode.OK });
        return result;
      } catch (error) {
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        span.end();
      }
    });
  }

  /** Convenience helper for synchronous work that must stay inside the active span. */
  withSpanSync<T>(name: string, attributes: Attributes, fn: (span: Span) => T): T {
    return this.tracer.startActiveSpan(name, { attributes }, (span) => {
      try {
        return fn(span);
      } catch (error) {
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    });
  }

  private finished() {
    return this.exporter.getFinishedSpans();
  }

  listTraces(options: { limit?: number; offset?: number; name?: string; since?: string } = {}): {
    traces: TraceNode[];
    total: number;
  } {
    const spans = this.finished().filter((span) => {
      if (options.name && !span.name.includes(options.name)) return false;
      if (options.since && new Date(span.startTime[0] * 1000 + span.startTime[1] / 1_000_000).toISOString() < options.since) return false;
      return true;
    });
    const byTrace = new Map<string, typeof spans>();
    for (const span of spans) {
      const traceId = span.spanContext().traceId;
      const list = byTrace.get(traceId) ?? [];
      list.push(span);
      byTrace.set(traceId, list);
    }
    const allTraces: TraceNode[] = [];
    for (const [traceId, traceSpans] of byTrace) {
      const nodes = new Map<string, TraceNode>();
      for (const span of traceSpans) {
        nodes.set(span.spanContext().spanId, {
          traceId,
          spanId: span.spanContext().spanId,
          parentSpanId: span.parentSpanContext?.spanId ?? null,
          name: span.name,
          startTime: new Date(span.startTime[0] * 1000 + span.startTime[1] / 1_000_000).toISOString(),
          durationMs: Math.round((span.duration[0] * 1000 + span.duration[1] / 1_000_000) * 100) / 100,
          status: span.status.code === SpanStatusCode.ERROR ? "error" : "ok",
          attributes: plainAttributes(span.attributes),
          children: []
        });
      }
      const roots: TraceNode[] = [];
      for (const node of nodes.values()) {
        const parent = node.parentSpanId ? nodes.get(node.parentSpanId) : undefined;
        if (parent) parent.children.push(node);
        else roots.push(node);
      }
      if (roots.length === 0 && nodes.size > 0) roots.push([...nodes.values()][0]!);
      allTraces.push(...roots);
    }
    allTraces.sort((left, right) => right.startTime.localeCompare(left.startTime));
    const offset = Math.max(0, options.offset ?? 0);
    const limit = Math.min(200, Math.max(1, options.limit ?? 50));
    return { traces: allTraces.slice(offset, offset + limit), total: allTraces.length };
  }

  summary(): TraceSummary {
    const spans = this.finished();
    const traceIds = new Set(spans.map((span) => span.spanContext().traceId));
    const errorSpans = spans.filter((span) => span.status.code === SpanStatusCode.ERROR).length;
    const durations = spans.map((span) => span.duration[0] * 1000 + span.duration[1] / 1_000_000);
    const roots = this.listTraces({ limit: 10 }).traces;
    return {
      spans: spans.length,
      traces: traceIds.size,
      errorSpans,
      errorRate: spans.length === 0 ? 0 : Math.round((errorSpans / spans.length) * 1000) / 10,
      p50DurationMs: Math.round(percentile(durations, 50) * 100) / 100,
      p95DurationMs: Math.round(percentile(durations, 95) * 100) / 100,
      recent: roots.map((root) => ({
        traceId: root.traceId,
        root: root.name,
        startTime: root.startTime,
        durationMs: root.durationMs,
        spanCount: 1 + countChildren(root)
      }))
    };
  }

  shutdown(): Promise<void> {
    this.exporter.reset();
    return Promise.resolve();
  }
}

function countChildren(node: TraceNode): number {
  return node.children.reduce((total, child) => total + 1 + countChildren(child), 0);
}
