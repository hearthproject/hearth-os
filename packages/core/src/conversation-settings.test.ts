import { describe, expect, it } from "vitest";
import { defaultConversationSettings, mergeConversationSettings } from "./types.ts";

describe("mergeConversationSettings", () => {
  it("keeps a patched approval mode instead of forcing full access", () => {
    const merged = mergeConversationSettings(defaultConversationSettings(), { approvalMode: "workspace" });
    expect(merged.approvalMode).toBe("workspace");
  });

  it("keeps the stored approval mode when the patch omits it", () => {
    const stored = { ...defaultConversationSettings("necessary"), permissionProfile: "read-only" as const };
    const merged = mergeConversationSettings(stored, { agentMode: "team" });
    expect(merged.approvalMode).toBe("necessary");
    expect(merged.permissionProfile).toBe("read-only");
  });

  it("stores a permission profile patch and defaults to workspace", () => {
    const merged = mergeConversationSettings(defaultConversationSettings(), { permissionProfile: "workspace" });
    expect(merged.permissionProfile).toBe("workspace");
    expect(defaultConversationSettings().permissionProfile).toBe("workspace");
  });
});
