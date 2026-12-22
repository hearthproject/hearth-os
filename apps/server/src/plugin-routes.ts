import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { JsonObject, PluginChangePlanV1, PluginOperationV1 } from "@hearth/plugin-api";
import {
  BuildApprovalRequiredError,
  PlanValidationError,
  PluginHost,
  PluginHostError,
  StaleGenerationError
} from "./plugin-host.ts";
import { PluginAutomationError, PluginAutomationService } from "./plugin-automations.ts";
import { PluginPackageError } from "./plugin-installer.ts";

const mutationBaseSchema = z.object({
  clientRequestId: z.string().min(1).max(200),
  expectedGenerationId: z.string().min(1).max(200),
  approvedBuilds: z.array(z.string()).optional()
});

const installSchema = mutationBaseSchema.extend({
  kind: z.enum(["npm", "git", "tarball", "local"]),
  locator: z.string().min(1),
  version: z.string().optional(),
  packageName: z.string().optional(),
  originalRequest: z.string().optional()
});

const planSchema = z.object({
  plan: z.custom<PluginChangePlanV1>((value) => (
    Boolean(value) && typeof value === "object" && (value as PluginChangePlanV1).schemaVersion === 1
  ), "invalid plugin change plan")
});

const applyPlanSchema = mutationBaseSchema.extend({ approvedBuilds: z.array(z.string()).optional() });
const configSchema = mutationBaseSchema.extend({ config: z.record(z.string(), z.unknown()) });
const mutationOnlySchema = mutationBaseSchema;
const triggerRunSchema = z.object({
  input: z.record(z.string(), z.unknown()).optional(),
  clientRequestId: z.string().min(1).max(200).optional()
});

export interface PluginRouteDispatchInput {
  pluginId: string;
  method: string;
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
  generationId?: string | null;
}

export interface PluginRouteDispatchResult {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

const DYNAMIC_ROUTE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u;

/**
 * Matches a plugin route descriptor against the concrete request path.
 * Dynamic `:name` segments match exactly one non-empty, non-control segment.
 * The descriptor is used for dispatch only; handlers read concrete values from
 * `request.path` so the host never invents an undocumented params object.
 */
export function pluginRoutePathMatches(descriptorPath: string, requestPath: string): boolean {
  const pattern = descriptorPath.split("?")[0] ?? "";
  if (pattern === requestPath) return true;
  if (!pattern.startsWith("/") || !requestPath.startsWith("/")) return false;
  if (pattern.includes("//") || requestPath.includes("//")) return false;
  if (pattern.endsWith("/") || requestPath.endsWith("/")) return false;
  const patternSegments = pattern.slice(1).split("/");
  const requestSegments = requestPath.slice(1).split("/");
  if (patternSegments.length !== requestSegments.length) return false;
  return patternSegments.every((segment, index) => {
    if (!segment.startsWith(":")) return segment === requestSegments[index];
    if (!/^:[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(segment)) return false;
    return DYNAMIC_ROUTE_SEGMENT.test(requestSegments[index] ?? "");
  });
}

export async function dispatchPluginRoute(
  host: PluginHost,
  input: PluginRouteDispatchInput
): Promise<PluginRouteDispatchResult | null> {
  const entries = host.capabilitiesFor(input.generationId ?? host.generationId).routeEntries.filter(({ pluginId, contribution }) => (
    pluginId === input.pluginId
    && contribution.method === input.method
    && pluginRoutePathMatches(contribution.path, input.path)
  ));
  if (entries.length > 1) {
    throw new Error(`PLUGIN_ROUTE_AMBIGUOUS: ${input.method} ${input.path}`);
  }
  const entry = entries[0];
  if (!entry) return null;
  const result = await entry.contribution.handler({
    method: input.method,
    path: input.path,
    query: input.query ?? {},
    headers: input.headers ?? {},
    body: input.body,
    signal: input.signal ?? new AbortController().signal
  });
  return {
    status: result.status ?? 200,
    headers: result.headers ?? {},
    body: result.body
  };
}
const actorFor = (request: FastifyRequest) => ({ kind: "user" as const, id: `api:${request.ip}` });

function sendPluginError(reply: FastifyReply, error: unknown) {
  if (error instanceof StaleGenerationError) {
    return reply.code(409).send({ error: error.code, message: error.message, details: error.details, nextStep: "重新读取当前 generation 并重新生成计划" });
  }
  if (error instanceof BuildApprovalRequiredError) {
    return reply.code(428).send({ error: error.code, message: error.message, details: error.details, nextStep: "展示插件专用审批卡并批准 pendingBuilds" });
  }
  if (error instanceof PlanValidationError) {
    return reply.code(422).send({ error: error.code, message: error.message, details: error.details, nextStep: "调用 plugin_inspect.validate_plan 修正计划" });
  }
  if (error instanceof PluginHostError || error instanceof PluginPackageError) {
    const status = error.code === "PLUGIN_NOT_FOUND" ? 404
      : error.code === "OPERATION_CANCELLED" ? 409
        : error.code.includes("INVALID") || error.code.includes("NOT_APPROVED") ? 422
          : 400;
    return reply.code(status).send({ error: error.code, message: error.message, details: error.details });
  }
  return reply.code(500).send({
    error: "PLUGIN_API_FAILED",
    message: error instanceof Error ? error.message : String(error)
  });
}

function writeSse(reply: FastifyReply, event: string, data: unknown): void {
  reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function sendAutomationError(reply: FastifyReply, error: unknown) {
  if (error instanceof PluginAutomationError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  return reply.code(500).send({
    error: "PLUGIN_AUTOMATION_FAILED",
    message: error instanceof Error ? error.message : String(error)
  });
}

export async function registerPluginRoutes(app: FastifyInstance, host: PluginHost, automations: PluginAutomationService): Promise<void> {
  app.get("/api/plugins", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    const inspect = host.inspect();
    return {
      ...inspect,
      generationId: host.generationId,
      profile: host.currentRequest.profile,
      bundles: host.currentRequest.bundles
    };
  });

  app.get("/api/plugins/inspect", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return {
      ...host.inspect(),
      runtime: host.capabilitiesFor(),
      modes: host.capabilitiesFor().modeEntries.map((entry) => ({
        ...entry.contribution,
        pluginId: entry.pluginId
      })),
      profile: host.currentRequest.profile,
      bundles: host.currentRequest.bundles,
      manifests: host.currentRequest.manifests,
      history: host.manager.generations().slice(-20)
    };
  });

  app.get("/api/plugins/generations/current", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return host.generation ?? { generation: null };
  });

  app.get<{ Querystring: { pluginId?: string } }>("/api/plugins/triggers", async (request, reply) => {
    reply.header("cache-control", "no-store");
    return { triggers: automations.listTriggers(request.query.pluginId) };
  });

  app.post<{ Params: { pluginId: string; triggerId: string } }>("/api/plugins/:pluginId/triggers/:triggerId/run", async (request, reply) => {
    const parsed = triggerRunSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_TRIGGER_RUN", message: "触发器运行参数无效", details: parsed.error.issues });
    try {
      const record = automations.fireManual(
        request.params.pluginId,
        request.params.triggerId,
        (parsed.data.input ?? {}) as JsonObject,
        parsed.data.clientRequestId ? `manual:${parsed.data.clientRequestId}` : undefined
      );
      return reply.code(202).send({ run: record });
    } catch (error) {
      return sendAutomationError(reply, error);
    }
  });

  app.post<{ Params: { pluginId: string; triggerId: string } }>("/api/plugins/:pluginId/triggers/:triggerId/webhook", async (request, reply) => {
    const body = request.body;
    if (body !== undefined && (!body || typeof body !== "object" || Array.isArray(body))) {
      return reply.code(400).send({ error: "INVALID_WEBHOOK_PAYLOAD", message: "Webhook 请求体必须是 JSON 对象" });
    }
    const supplied = body && typeof body === "object" ? (body as Record<string, unknown>).clientRequestId : undefined;
    const deliveryId = String(request.headers["x-hearth-delivery-id"] ?? request.headers["idempotency-key"] ?? supplied ?? request.id);
    try {
      const record = automations.fireWebhook(
        request.params.pluginId,
        request.params.triggerId,
        (body ?? {}) as JsonObject,
        deliveryId
      );
      return reply.code(202).send({ run: record });
    } catch (error) {
      return sendAutomationError(reply, error);
    }
  });

  app.get<{ Querystring: { limit?: string; pluginId?: string; status?: string } }>("/api/plugins/workflows/runs", async (request, reply) => {
    const limit = Math.min(500, Math.max(1, Number(request.query.limit ?? 100) || 100));
    reply.header("cache-control", "no-store");
    const runs = automations.listWorkflowRuns(limit).filter((run) => (
      (!request.query.pluginId || run.pluginId === request.query.pluginId)
      && (!request.query.status || run.status === request.query.status)
    ));
    return { runs };
  });

  app.get<{ Params: { id: string } }>("/api/plugins/workflows/runs/:id", async (request, reply) => {
    const run = automations.getWorkflowRun(request.params.id);
    if (!run) return reply.code(404).send({ error: "WORKFLOW_RUN_NOT_FOUND", message: "插件工作流运行不存在" });
    reply.header("cache-control", "no-store");
    return { run };
  });

  app.post<{ Params: { id: string } }>("/api/plugins/workflows/runs/:id/cancel", async (request, reply) => {
    const run = automations.cancelWorkflowRun(request.params.id);
    if (!run) return reply.code(404).send({ error: "WORKFLOW_RUN_NOT_FOUND", message: "插件工作流运行不存在" });
    return reply.code(202).send({ run });
  });

  app.get<{ Querystring: { limit?: string } }>("/api/plugins/operations", async (request, reply) => {
    const limit = Math.min(500, Math.max(1, Number(request.query.limit ?? 100) || 100));
    reply.header("cache-control", "no-store");
    return { operations: await host.operationsList(limit), audit: host.audit.list(undefined, limit) };
  });

  app.post("/api/plugins/plans", async (request, reply) => {
    const parsed = planSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_PLUGIN_PLAN", message: "插件计划结构无效" });
    const plan = parsed.data.plan;
    const validation = host.validatePlan(plan);
    if (validation.ok) await host.savePlan(plan);
    return reply.code(validation.ok ? 201 : 422).send({ plan, validation });
  });

  app.post<{ Params: { id: string } }>("/api/plugins/plans/:id/apply", async (request, reply) => {
    const parsed = applyPlanSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_PLUGIN_MUTATION", message: "需要 clientRequestId 与 expectedGenerationId" });
    try {
      const plan = await host.plans.get(request.params.id);
      if (!plan) return reply.code(404).send({ error: "PLAN_NOT_FOUND", message: "插件计划不存在" });
      return await host.applyPlan(plan, {
        clientRequestId: parsed.data.clientRequestId,
        expectedGenerationId: parsed.data.expectedGenerationId,
        ...(parsed.data.approvedBuilds ? { approvedBuilds: parsed.data.approvedBuilds } : {}),
        actor: actorFor(request)
      });
    } catch (error) {
      return sendPluginError(reply, error);
    }
  });

  app.post("/api/plugins/install", async (request, reply) => {
    const parsed = installSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_PACKAGE_INSTALL", message: "插件包安装参数无效", details: parsed.error.issues });
    try {
      return await host.install({
        kind: parsed.data.kind,
        locator: parsed.data.locator,
        ...(parsed.data.version ? { version: parsed.data.version } : {}),
        ...(parsed.data.packageName ? { packageName: parsed.data.packageName } : {}),
        ...(parsed.data.approvedBuilds ? { approvedBuilds: parsed.data.approvedBuilds } : {}),
        ...(parsed.data.originalRequest ? { originalRequest: parsed.data.originalRequest } : {}),
        clientRequestId: parsed.data.clientRequestId,
        expectedGenerationId: parsed.data.expectedGenerationId,
        actor: actorFor(request)
      });
    } catch (error) {
      return sendPluginError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/plugins/:id/enable", async (request, reply) => {
    const parsed = mutationOnlySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_PLUGIN_MUTATION", message: "需要 clientRequestId 与 expectedGenerationId" });
    try {
      return await host.enable(request.params.id, parsed.data);
    } catch (error) {
      return sendPluginError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/plugins/:id/disable", async (request, reply) => {
    const parsed = mutationOnlySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_PLUGIN_MUTATION", message: "需要 clientRequestId 与 expectedGenerationId" });
    try {
      return await host.disable(request.params.id, parsed.data);
    } catch (error) {
      return sendPluginError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>("/api/plugins/:id", async (request, reply) => {
    const parsed = configSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_PLUGIN_MUTATION", message: "需要完整 config、clientRequestId 与 expectedGenerationId" });
    try {
      return await host.updateConfig(request.params.id, parsed.data.config as JsonObject, parsed.data);
    } catch (error) {
      return sendPluginError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/plugins/:id", async (request, reply) => {
    const parsed = mutationOnlySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_PLUGIN_MUTATION", message: "需要 clientRequestId 与 expectedGenerationId" });
    try {
      return await host.remove(request.params.id, parsed.data);
    } catch (error) {
      return sendPluginError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: { clientRequestId?: string; expectedGenerationId?: string } }>("/api/plugins/:id/probe", async (request, reply) => {
    const parsed = mutationOnlySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_PLUGIN_PROBE", message: "probe 需要 clientRequestId 与 expectedGenerationId" });
    if (parsed.data.expectedGenerationId !== host.generationId) {
      return sendPluginError(reply, new StaleGenerationError(parsed.data.expectedGenerationId, host.generationId));
    }
    return host.probe(request.params.id);
  });

  app.get<{ Params: { id: string } }>("/api/plugins/operations/:id", async (request, reply) => {
    const operation = await host.operation(request.params.id);
    if (!operation) return reply.code(404).send({ error: "OPERATION_NOT_FOUND", message: "插件操作不存在" });
    return { operation, audit: host.audit.list(request.params.id) };
  });

  app.get<{ Params: { id: string } }>("/api/plugins/operations/:id/events", async (request, reply) => {
    const operation = await host.operation(request.params.id);
    if (!operation) return reply.code(404).send({ error: "OPERATION_NOT_FOUND", message: "插件操作不存在" });
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no"
    });
    let closed = false;
    const writeOperation = (item: PluginOperationV1) => {
      if (closed || item.operationId !== request.params.id) return;
      writeSse(reply, item.phase === "settled" ? "plugin.operation.settled" : "plugin.operation.started", item);
      if (item.phase === "settled") cleanup();
    };
    const unsubscribe = host.onOperation((event) => {
      if (event.type === "plugin.operation.started" || event.type === "plugin.operation.settled") writeOperation(event.operation);
    });
    const heartbeat = setInterval(() => { if (!closed) reply.raw.write(": heartbeat\n\n"); }, 15_000);
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      if (!reply.raw.writableEnded) reply.raw.end();
    };
    reply.raw.on("close", cleanup);
    reply.raw.on("error", cleanup);
    writeOperation(operation);
  });

  app.post<{ Params: { id: string } }>("/api/plugins/operations/:id/cancel", async (request, reply) => {
    const operation = await host.cancel(request.params.id);
    if (!operation) return reply.code(404).send({ error: "OPERATION_NOT_FOUND", message: "插件操作不存在" });
    return { operation };
  });

  app.post<{ Params: { id: string } }>("/api/plugins/operations/:id/rollback", async (request, reply) => {
    const body = request.body as { clientRequestId?: unknown } | null;
    const parsed = z.object({ clientRequestId: z.string().min(1).max(200) }).safeParse(body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_ROLLBACK", message: "rollback 需要 clientRequestId" });
    try {
      return await host.rollback(request.params.id, parsed.data.clientRequestId);
    } catch (error) {
      return sendPluginError(reply, error);
    }
  });

  app.all<{ Params: { pluginId: string; "*": string } }>("/api/ext/:pluginId/*", async (request, reply) => {
    const path = `/${request.params["*"] ?? ""}`;
    const controller = new AbortController();
    const abort = () => controller.abort();
    request.raw.once("aborted", abort);
    request.raw.once("close", abort);
    try {
      const result = await dispatchPluginRoute(host, {
        pluginId: request.params.pluginId,
        method: request.method,
        path,
        query: Object.fromEntries(Object.entries(request.query as Record<string, unknown>).map(([key, value]) => [key, String(value)])),
        headers: Object.fromEntries(Object.entries(request.headers).map(([key, value]) => [key, Array.isArray(value) ? value.join(",") : String(value ?? "")])),
        body: request.body,
        signal: controller.signal
      });
      if (!result) return reply.code(404).send({ error: "PLUGIN_ROUTE_NOT_FOUND", message: "插件路由不存在" });
      for (const [key, value] of Object.entries(result.headers)) reply.header(key, value);
      return reply.code(result.status).send(result.body);
    } finally {
      request.raw.off("aborted", abort);
      request.raw.off("close", abort);
    }
  });
}
