import { describe, expect, it } from "vitest";
import { classifyTool } from "./action-policy.ts";

describe("runtime control tool policy", () => {
  it.each(["submit_plan", "todo_write", "todo_read", "tool_search", "tool_call", "finish_task", "ask_user", "get_goal", "create_goal", "update_goal", "expand_ref"])(
    "allows %s without asking for external-impact approval",
    (toolName) => {
      expect(classifyTool(toolName)).toMatchObject({
        actionClass: "local_read",
        requiresApproval: false
      });
    }
  );

  it("still requires approval for an unknown external tool", () => {
    expect(classifyTool("opaque_external_action")).toMatchObject({
      actionClass: "unknown",
      requiresApproval: true
    });
  });
});