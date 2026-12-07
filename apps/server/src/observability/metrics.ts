export interface HistogramDefinition {
  name: string;
  help: string;
  buckets: number[];
}

export interface HistogramSeries {
  labels: Record<string, string>;
  buckets: number[];
  count: number;
  sum: number;
}

const DEFINITIONS: HistogramDefinition[] = [
  { name: "hearth_http_request_duration_ms", help: "HTTP request latency", buckets: [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000] },
  { name: "hearth_model_duration_ms", help: "Model request latency", buckets: [50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000] },
  { name: "hearth_tool_duration_ms", help: "Tool execution latency", buckets: [10, 50, 100, 250, 500, 1000, 2500, 5000, 15000] },
  { name: "hearth_queue_duration_ms", help: "Time waiting in the scheduler queue", buckets: [10, 50, 100, 500, 1000, 5000, 30000, 120000] },
  { name: "hearth_model_tokens", help: "Model token usage", buckets: [100, 500, 1000, 5000, 10000, 50000, 100000, 500000] },
  { name: "hearth_run_cost_usd", help: "Run cost in USD", buckets: [0.001, 0.01, 0.05, 0.1, 0.5, 1, 5, 20] }
];

function labelKey(labels: Record<string, string>): string {
  return Object.entries(labels)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}="${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`)
    .join(",");
}

function renderLabels(labels: Record<string, string>, extra?: string): string {
  const parts = Object.entries(labels).sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) =>
    `${key}="${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`
  );
  if (extra) parts.push(extra);
  return parts.length > 0 ? `{${parts.join(",")}}` : "";
}

export class MetricsRegistry {  private readonly histograms = new Map<string, Map<string, HistogramSeries>>();
  private readonly counters = new Map<string, { name: string; labels: Record<string, string>; value: number }>();

  record(name: string, value: number, labels: Record<string, string> = {}): void {
    const definition = DEFINITIONS.find((item) => item.name === name);
    if (!definition) throw new Error(`unknown metric: ${name}`);
    if (!Number.isFinite(value) || value < 0) throw new Error(`invalid metric value: ${value}`);
    const seriesMap = this.histograms.get(name) ?? new Map<string, HistogramSeries>();
    const key = labelKey(labels);
    const series = seriesMap.get(key) ?? { labels: { ...labels }, buckets: definition.buckets.map(() => 0), count: 0, sum: 0 };
    series.count += 1;
    series.sum += value;
    const bucketIndex = definition.buckets.findIndex((bucket) => value <= bucket);
    if (bucketIndex >= 0) series.buckets[bucketIndex] = (series.buckets[bucketIndex] ?? 0) + 1;
    seriesMap.set(key, series);
    this.histograms.set(name, seriesMap);
  }

  increment(name: string, labels: Record<string, string> = {}, value = 1): void {
    const key = `${name}|${labelKey(labels)}`;
    const existing = this.counters.get(key);
    this.counters.set(key, {
      name,
      labels: { ...labels },
      value: (existing?.value ?? 0) + value
    });
  }

  snapshot(): {
    modelP50Ms: number;
    modelP95Ms: number;
    toolP50Ms: number;
    toolP95Ms: number;
    tokens: number;
    costUsd: number;
    schedulerFailures: number;
    samples: number;
  } {
    const percentile = (name: string, p: number): number => {
      const definition = DEFINITIONS.find((item) => item.name === name);
      const seriesMap = this.histograms.get(name);
      if (!definition || !seriesMap) return 0;
      let total = 0;
      for (const series of seriesMap.values()) total += series.count;
      if (total === 0) return 0;
      const target = Math.ceil((p / 100) * total);
      const counts = definition.buckets.map((_, index) =>
        [...seriesMap.values()].reduce((sum, series) => sum + (series.buckets[index] ?? 0), 0)
      );
      let cumulative = 0;
      for (const [index, count] of counts.entries()) {
        cumulative += count;
        if (cumulative >= target) return definition.buckets[index] ?? 0;
      }
      return definition.buckets[definition.buckets.length - 1] ?? 0;
    };
    const total = (name: string): number => {
      const seriesMap = this.histograms.get(name);
      if (!seriesMap) return 0;
      return [...seriesMap.values()].reduce((sum, series) => sum + series.sum, 0);
    };
    const samples = [...this.histograms.values()].reduce(
      (sum, seriesMap) => sum + [...seriesMap.values()].reduce((inner, series) => inner + series.count, 0),
      0
    );
    return {
      modelP50Ms: percentile("hearth_model_duration_ms", 50),
      modelP95Ms: percentile("hearth_model_duration_ms", 95),
      toolP50Ms: percentile("hearth_tool_duration_ms", 50),
      toolP95Ms: percentile("hearth_tool_duration_ms", 95),
      tokens: total("hearth_model_tokens"),
      costUsd: total("hearth_run_cost_usd"),
      schedulerFailures: [...this.counters.values()]
        .filter((counter) => counter.name === "hearth_scheduler_failures_total")
        .reduce((sum, counter) => sum + counter.value, 0),
      samples
    };
  }

  render(): string {
    const lines: string[] = [];
    for (const definition of DEFINITIONS) {
      const seriesMap = this.histograms.get(definition.name);
      if (!seriesMap || seriesMap.size === 0) continue;
      lines.push(`# HELP ${definition.name} ${definition.help}`);
      lines.push(`# TYPE ${definition.name} histogram`);
      for (const series of seriesMap.values()) {
        let cumulative = 0;
        for (const [index, bucket] of definition.buckets.entries()) {
          cumulative += series.buckets[index] ?? 0;
          lines.push(`${definition.name}_bucket${renderLabels(series.labels, `le="${bucket}"`)} ${cumulative}`);
        }
        lines.push(`${definition.name}_bucket${renderLabels(series.labels, 'le="+Inf"')} ${series.count}`);
        lines.push(`${definition.name}_sum${renderLabels(series.labels)} ${series.sum}`);
        lines.push(`${definition.name}_count${renderLabels(series.labels)} ${series.count}`);
      }
    }
    const counterNames = [...new Set([...this.counters.values()].map((counter) => counter.name))];
    for (const name of counterNames) {
      lines.push(`# TYPE ${name} counter`);
      for (const counter of [...this.counters.values()]
        .filter((item) => item.name === name)
        .sort((left, right) => labelKey(left.labels).localeCompare(labelKey(right.labels)))) {
        lines.push(`${name}${renderLabels(counter.labels)} ${counter.value}`);
      }
    }
    return `${lines.join("\n")}\n`;
  }
}

export function metricDefinitions(): HistogramDefinition[] {
  return DEFINITIONS.map((definition) => ({ ...definition, buckets: [...definition.buckets] }));
}
