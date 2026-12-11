import {
  ToolExecutionHandle,
  hashJson,
  operationIdFor,
  resultDigest,
  type AgentTool,
  type AgentToolCall,
  type AgentToolContext,
  type AgentToolEffect,
  type AgentToolResult,
  type OperationLedger,
  type OperationResourceRef
} from "@hearth/agent-runtime";

export interface ExecutorToolGatewayInput {
  tool: AgentTool;
  call: AgentToolCall;
  context: AgentToolContext;
  taskId: string;
  runId: string;
  signal: AbortSignal;
  ledger?: OperationLedger | undefined;
}

/**
 * Host-owned execution boundary for dynamic executors.
 *
 * A plugin executor may select and call a tool, but this function owns the
 * durable prepare/dispatch/settle ledger and the unknown-outcome stop.
 */
export async function executeExecutorTool(input: ExecutorToolGatewayInput): Promise<AgentToolResult> {
  const effect = effectForTool(input.tool, input.call.arguments);
  const operationId = operationIdFor(input.runId, input.call.id);
  if (input.ledger) {
    const existing = await input.ledger.get(operationId);
    if (existing) {
      return {
        content: `工具调用 ${input.call.name} 已进入持久账本 ${existing.phase}，不能重复派发。`,
        isError: true,
        error: { code: "INTERNAL", retryable: false },
        metadata: {
          operationId,
          operationPhase: existing.phase,
          operationUnsettled: existing.phase !== "settled"
        }
      };
    }
    await input.ledger.prepare({
      operationId,
      runId: input.runId,
      taskId: input.taskId,
      toolCallId: input.call.id,
      toolName: input.call.name,
      argsHash: hashJson(input.call.arguments),
      effect,
      startedAt: new Date().toISOString()
    });
    await input.ledger.dispatch({ operationId, dispatchedAt: new Date().toISOString() });
  }

  const outcome = await ToolExecutionHandle.start(
    input.tool,
    input.call,
    input.context,
    input.tool.definition.timeoutMs ?? 120_000,
    input.signal
  ).wait();
  let result = outcome.result ?? {
    content: outcome.error instanceof Error
      ? `工具执行失败：${outcome.error.message}`
      : "工具执行失败",
    isError: true,
    error: { code: "INTERNAL" as const, retryable: false }
  };
  if (result.metadata?.receipt == null && effect === "external_write" && !result.isError) {
    result = {
      ...result,
      content: `${result.content}\n\n[外部写操作没有返回回执，结果按未知处理。]`,
      isError: true,
      error: { code: "INTERNAL", retryable: false },
      metadata: {
        ...result.metadata,
        operationPhase: "unknown",
        operationUnsettled: true,
        requiresReconciliation: true
      }
    };
  }
  const phase = outcome.status === "completed" && !result.metadata?.operationUnsettled ? "settled" : "unknown";
  if (input.ledger) {
    try {
      await input.ledger.settle({
        operationId,
        phase,
        resultDigest: resultDigest(result),
        errorCode: result.error?.code ?? null,
        ...(result.metadata?.effectRef ? { effectRef: String(result.metadata.effectRef) } : {}),
        ...(result.metadata?.receipt === undefined ? {} : { receipt: result.metadata.receipt }),
        resources: resourcesFor(result)
      });
    } catch (error) {
      result = {
        ...result,
        content: `${result.content}\n\n[操作账本结算失败，结果按未知处理：${error instanceof Error ? error.message : String(error)}]`,
        isError: true,
        error: { code: "INTERNAL", retryable: false },
        metadata: { ...result.metadata, operationUnsettled: true }
      };
    }
  }
  return {
    ...result,
    metadata: {
      ...result.metadata,
      ...(input.ledger ? { operationId, operationPhase: phase } : {}),
      ...(phase === "unknown" ? { operationUnsettled: true } : {})
    }
  };
}

function effectForTool(tool: AgentTool, args: unknown): AgentToolEffect {
  return tool.definition.effectForArgs?.(args) ?? tool.definition.effect ?? "unknown";
}

function resourcesFor(result: AgentToolResult): OperationResourceRef[] {
  const metadata = result.metadata;
  if (metadata?.jobId && metadata.jobKind) {
    return [{
      kind: metadata.jobKind === "shell" || metadata.jobKind === "background_tool" ? "process" : metadata.jobKind,
      id: metadata.jobId,
      meta: { status: metadata.jobStatus ?? "registered" }
    }];
  }
  return [];
}
