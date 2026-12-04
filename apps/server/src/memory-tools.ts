import type { AgentTool, AgentToolResult } from "@hearth/agent-runtime";
import type { MemoryKind } from "@hearth/core";
import type { MemoryService } from "./memory.ts";

const PROPOSABLE_KINDS = new Set<MemoryKind>(["preference", "fact", "project", "commitment"]);
const MAX_CONTENT = 2000;

export interface MemoryToolOptions {
  memory: MemoryService;
  taskId: string;
  runId: string;
}

export function createMemoryProposalTools(options: MemoryToolOptions): AgentTool[] {
  return [proposeMemoryTool(options)];
}

function proposeMemoryTool({ memory, taskId }: MemoryToolOptions): AgentTool {
  return {
    definition: {
      name: "propose_memory",
      description: [
        "当用户明确说“记住/以后都/我的偏好是”，或明确陈述了一条稳定、可复用的个人偏好、事实、项目或承诺时，提出一条待确认记忆。",
        "只产生候选，不会立刻生效；不要声称已经记住。用户没有明确表达时不要调用。",
        "content 用第三人称写清楚事实或偏好；evidence 必须是用户原话的简短摘录。"
      ].join(" "),
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["preference", "fact", "project", "commitment"], description: "记忆类型" },
          content: { type: "string", description: "要记住的内容，尽量具体、可复用" },
          subjectKey: { type: "string", description: "稳定主题键，例如 preference.tone 或 project.hearth.deadline" },
          scope: { type: "string", description: "适用范围：global、chat、project:<id> 或任务类型；默认 global" },
          evidence: { type: "string", description: "用户原话摘录，用来证明这条记忆不是模型臆测" },
          sensitivity: { type: "string", enum: ["normal", "sensitive"], description: "敏感内容只会成为候选，默认不自动召回" },
          tags: { type: "array", items: { type: "string" }, description: "可选标签" }
        },
        required: ["kind", "content", "subjectKey", "evidence"],
        additionalProperties: false
      }
    },
    async execute(input): Promise<AgentToolResult> {
      const args = input && typeof input === "object" && !Array.isArray(input)
        ? input as Record<string, unknown>
        : {};
      const kind = String(args.kind ?? "");
      const content = String(args.content ?? "").trim();
      const subjectKey = String(args.subjectKey ?? "").trim();
      const evidence = String(args.evidence ?? "").trim();
      if (!PROPOSABLE_KINDS.has(kind as MemoryKind)) return failure("kind 只能是 preference、fact、project 或 commitment。");
      if (!content || content.length > MAX_CONTENT) return failure(`content 不能为空且不能超过 ${MAX_CONTENT} 字。`);
      if (!subjectKey) return failure("缺少 subjectKey。");
      if (!evidence) return failure("缺少 evidence：必须引用用户原话。");
      try {
        const proposal = memory.propose({
          kind: kind as MemoryKind,
          content,
          subjectKey,
          evidence,
          ...(typeof args.scope === "string" && args.scope.trim() ? { scope: args.scope.trim() } : {}),
          ...(args.sensitivity === "sensitive" ? { sensitivity: "sensitive" as const } : {}),
          ...(Array.isArray(args.tags) ? { tags: args.tags.filter((tag): tag is string => typeof tag === "string") } : {})
        });
        return {
          content: JSON.stringify({
            status: proposal.status,
            id: proposal.id,
            message: "已创建待确认记忆。只有用户在记忆页确认后才会参与召回。",
            taskId
          }, null, 2)
        };
      } catch (error) {
        return failure(error instanceof Error ? error.message : "创建记忆候选失败", "MEMORY_PROPOSAL_FAILED");
      }
    }
  };
}

function failure(message: string, code = "INVALID_ARGUMENT"): AgentToolResult {
  return { content: JSON.stringify({ error: code, message }, null, 2), isError: true };
}
