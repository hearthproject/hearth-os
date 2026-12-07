import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.MONITOR_PORT ?? 4330);
const TARGET = (process.env.HEARTH_URL ?? "http://127.0.0.1:4317").replace(/\/$/, "");
const LIMITS = { total: 5000, concurrency: 200, rps: 1000, burst: 100 };

let current = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return Math.round(sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] * 10) / 10;
}

function summarize(run) {
  if (!run) return null;
  const end = run.finishedAt ?? Date.now();
  const elapsedMs = end - run.startedAt;
  const sorted = [...run.latencies].sort((a, b) => a - b);
  return {
    status: run.finishedAt ? (run.stopped ? "stopped" : "finished") : "running",
    config: run.config,
    sent: run.sent,
    done: run.done,
    errors: run.errors,
    codes: run.codes,
    elapsedMs,
    rps: elapsedMs > 0 ? Math.round((run.done / (elapsedMs / 1000)) * 10) / 10 : 0,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95)
  };
}

async function runLoad(config) {
  const run = {
    config,
    startedAt: Date.now(),
    finishedAt: null,
    stopped: false,
    sent: 0,
    done: 0,
    errors: 0,
    codes: {},
    latencies: []
  };
  current = run;
  const bucket = { tokens: config.burst, last: performance.now() };
  const take = async () => {
    if (!config.rps) return;
    for (;;) {
      const now = performance.now();
      bucket.tokens = Math.min(config.burst, bucket.tokens + ((now - bucket.last) / 1000) * config.rps);
      bucket.last = now;
      if (bucket.tokens >= 1) {
        bucket.tokens -= 1;
        return;
      }
      await sleep(((1 - bucket.tokens) / config.rps) * 1000);
    }
  };
  let next = 0;
  const worker = async () => {
    while (!run.stopped && next < config.total) {
      next += 1;
      await take();
      if (run.stopped) return;
      run.sent += 1;
      const t0 = performance.now();
      try {
        const res = await fetch(TARGET + config.path, {
          method: config.method,
          headers: config.body === undefined ? {} : { "content-type": "application/json" },
          body: config.body === undefined ? undefined : JSON.stringify(config.body)
        });
        await res.arrayBuffer();
        const key = String(res.status);
        run.codes[key] = (run.codes[key] ?? 0) + 1;
      } catch {
        run.errors += 1;
      }
      run.latencies.push(performance.now() - t0);
      run.done += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(config.concurrency, config.total) }, worker));
  run.finishedAt = Date.now();
}

function parseConfig(input) {
  const method = input.method === "POST" ? "POST" : "GET";
  const path = String(input.path ?? "");
  if (!path.startsWith("/api/") || path.includes("..")) throw new Error("path 必须以 /api/ 开头");
  const num = (value, name, min, max, fallback) => {
    const n = Number(value ?? fallback);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} 需为 ${min}-${max} 之间的整数`);
    return n;
  };
  return {
    method,
    path,
    body: input.body,
    total: num(input.total, "总请求数 N", 1, LIMITS.total, 100),
    concurrency: num(input.concurrency, "并发数 C", 1, LIMITS.concurrency, 20),
    rps: num(input.rps, "速率上限 rps", 0, LIMITS.rps, 0),
    burst: num(input.burst, "burst", 1, LIMITS.burst, 5)
  };
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw new Error("请求体过大");
  }
  return raw ? JSON.parse(raw) : {};
}

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  try {
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(await readFile(join(HERE, "index.html")));
    }
    if (req.method === "GET" && url.pathname === "/api/hearth-metrics") {
      try {
        const upstream = await fetch(`${TARGET}/api/metrics/prometheus`);
        const text = await upstream.text();
        res.writeHead(upstream.ok ? 200 : 502, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        return res.end(upstream.ok ? text : `Hearth 返回 ${upstream.status}`);
      } catch (error) {
        res.writeHead(502, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        return res.end(`无法连接 Hearth：${error.cause?.code ?? error.message}`);
      }
    }
    if (req.method === "GET" && url.pathname === "/api/load") {
      return json(res, 200, { run: summarize(current) });
    }
    if (req.method === "POST" && url.pathname === "/api/load") {
      if (current && !current.finishedAt) return json(res, 409, { message: "已有测试正在运行" });
      const config = parseConfig(await readJson(req));
      runLoad(config);
      return json(res, 202, { run: summarize(current) });
    }
    if (req.method === "POST" && url.pathname === "/api/load/stop") {
      if (current && !current.finishedAt) current.stopped = true;
      return json(res, 200, { run: summarize(current) });
    }
    return json(res, 404, { message: "not found" });
  } catch (error) {
    return json(res, 400, { message: error.message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Hearth 监控页面：http://127.0.0.1:${PORT}`);
  console.log(`监控目标：${TARGET}`);
});
