import { describe, expect, it } from "vitest";
import { MetricsRegistry, metricDefinitions } from "./metrics.ts";

describe("Prometheus metrics", () => {
  it("renders cumulative histogram buckets with stable names and labels", () => {
    const metrics = new MetricsRegistry();
    metrics.record("hearth_model_duration_ms", 120, { model: "fake/model", protocol: "openai" });
    metrics.record("hearth_model_duration_ms", 700, { model: "fake/model", protocol: "openai" });
    metrics.increment("hearth_scheduler_failures_total", { reason: "runner" });

    const text = metrics.render();
    expect(text).toContain("# TYPE hearth_model_duration_ms histogram");
    expect(text).toContain('hearth_model_duration_ms_bucket{model="fake/model",protocol="openai",le="100"} 0');
    expect(text).toContain('hearth_model_duration_ms_bucket{model="fake/model",protocol="openai",le="250"} 1');
    expect(text).toContain('hearth_model_duration_ms_bucket{model="fake/model",protocol="openai",le="1000"} 2');
    expect(text).toContain('hearth_model_duration_ms_count{model="fake/model",protocol="openai"} 2');
    expect(text).toContain('hearth_scheduler_failures_total{reason="runner"} 1');
  });

  it("escapes label values and rejects unknown metrics", () => {
    const metrics = new MetricsRegistry();
    metrics.record("hearth_tool_duration_ms", 12, { tool: 'a"b' });
    expect(metrics.render()).toContain('tool="a\\"b"');
    expect(() => metrics.record("hearth_missing", 1)).toThrow("unknown metric");
    expect(metricDefinitions().map((item) => item.name)).toContain("hearth_queue_duration_ms");
  });
});
