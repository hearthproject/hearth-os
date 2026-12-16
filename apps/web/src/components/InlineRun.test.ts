import { describe, expect, it } from "vitest";
import { collectEntries, isEntryExpanded } from "./InlineRun.tsx";
import type { TaskView } from "../lib/types.ts";
import type { EventEnvelope, TaskProgressDetail } from "@hearth/core";

function event(seq: number, id: string, detail: TaskProgressDetail, message = ""): EventEnvelope {
  return {
    seq,
    id,
    type: "task.progress",
    taskId: "task-1",
    runId: "run-1",
    payload: { kind: "native", message, detail },
    originInstanceId: null,
    originSeq: null,
    createdAt: "2026-11-22T00:00:00.000Z"
  };
}

function writeEvent(seq: number, path: string, content: string): EventEnvelope[] {
  return [
    event(seq, `start-${seq}`, { executorId: "native", eventType: "tool.started", title: "write_file", input: { path, content } }),
    event(seq + 1, `done-${seq}`, {
      executorId: "native",
      eventType: "tool.finished",
      title: "write_file",
      output: `已写入 ${path}`,
      status: "ok"
    })
  ];
}

function labelEntries(events: EventEnvelope[], expectedOutputs: readonly string[] = []) {
  return collectEntries(events as TaskView["events"], expectedOutputs)
    .filter((entry) => entry.type === "label");
}

function progress(seq: number, id: string, kind: string, message: string, detail: Record<string, unknown> = {}): EventEnvelope {
  return {
    ...event(seq, id, {}),
    payload: { kind, message, detail }
  };
}

describe("collectEntries 交付物完整展示", () => {  it("第一次写 result.md 时自动展开并保留完整正文", () => {
    const content = "# 项目介绍\n\n" + "正文".repeat(50);
    const [entry] = labelEntries(writeEvent(1, "result.md", content));
    expect(entry?.type).toBe("label");
    if (entry?.type !== "label") return;
    const tool = entry.tools[0];
    expect(tool?.file).toBe("result.md");
    expect(tool?.content).toBe(content);
    expect(tool?.autoExpand).toBe(true);
    expect(entry.text).toBe("写入 result.md");
  });

  it("同一任务里第二次写 result.md 不再自动展开", () => {
    const entries = labelEntries([
      ...writeEvent(1, "result.md", "第一版"),
      ...writeEvent(3, "result.md", "第二版")
    ]);
    expect(entries).toHaveLength(2);
    const [first, second] = entries;
    if (first?.type !== "label" || second?.type !== "label") return;
    expect(first.tools[0]?.autoExpand).toBe(true);
    expect(second.tools[0]?.autoExpand).toBeUndefined();
    expect(second.tools[0]?.content).toBe("第二版");
  });

  it("非交付物的写入不自动展开", () => {
    const [entry] = labelEntries(writeEvent(1, "notes/draft.md", "草稿"));
    if (entry?.type !== "label") return;
    expect(entry.tools[0]?.autoExpand).toBeUndefined();
  });

  it("expectedOutputs 里列出的文件也算交付物", () => {
    const [entry] = labelEntries(writeEvent(1, "docs/报告.md", "报告正文"), ["docs/报告.md"]);
    if (entry?.type !== "label") return;
    expect(entry.tools[0]?.autoExpand).toBe(true);
  });

  it("apply_patch 写 result.md 时展示补丁正文", () => {
    const patch = "*** Add File: result.md\n+# 结果\n+完成\n";
    const [entry] = labelEntries([
      event(1, "patch-1", { executorId: "native", eventType: "tool.started", title: "apply_patch", input: { patch } })
    ]);
    if (entry?.type !== "label") return;
    expect(entry.tools[0]?.file).toBe("result.md");
    expect(entry.tools[0]?.content).toBe(patch);
    expect(entry.tools[0]?.autoExpand).toBe(true);
  });

  it("hide submit_plan and todo control tools behind the checklist", () => {
    const entries = collectEntries([
      event(1, "plan-start", { executorId: "native", eventType: "tool.started", title: "submit_plan", input: { plan: "## 计划" } }),
      event(2, "plan-done", {
        executorId: "native",
        eventType: "tool.finished",
        title: "submit_plan",
        output: "计划已记录，共 2 步，开始按顺序执行。\n\n<active_plan>\ntitle: x\n</active_plan>",
        status: "completed"
      }),
      event(3, "todo-done", {
        executorId: "native",
        eventType: "tool.finished",
        title: "todo_write",
        output: "待办已更新",
        status: "completed"
      })
    ]);
    expect(entries).toEqual([]);
  });

  it("strips the internal active_plan block from narration", () => {
    const entries = collectEntries([
      event(1, "narration", {
        executorId: "native",
        eventType: "assistant.message",
        text: "开始执行。\n<active_plan>\ntitle: 内部计划\nsteps: p1 [pending]\n</active_plan>\n完成后核对结果。"
      })
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ type: "narration" });
    expect(entries[0]?.type === "narration" ? entries[0].text : "").not.toContain("active_plan");
  });

  it("用户手动折叠后覆盖自动展开", () => {
    const [entry] = labelEntries(writeEvent(1, "result.md", "正文"));
    if (entry?.type !== "label") return;
    expect(isEntryExpanded(entry, {})).toBe(true);
    expect(isEntryExpanded(entry, { [entry.key]: false })).toBe(false);
  });
});

describe("collectEntries 错误可读性", () => {
  it("把推理模型的思考落成一行可折叠的「思考」", () => {
    const entries = collectEntries([
      progress(1, "reason-1", "reasoning", "先确认主题变量在哪一层被覆盖", { eventType: "reasoning.message", text: "先确认主题变量在哪一层被覆盖" })
    ]);
    expect(entries).toEqual([
      { type: "reasoning", key: "reasoning:reason-1", text: "先确认主题变量在哪一层被覆盖" }
    ]);
  });

  it("参数生成中的占位行在真正调用开始后消失", () => {
    const entries = collectEntries([
      progress(1, "preview-1", "tool.preview", 'write_file {"path":"result.md"', {
        eventType: "tool.preview",
        title: "write_file",
        command: '{"path":"result.md"'
      }),
      event(2, "start-2", { executorId: "native", eventType: "tool.started", title: "write_file", input: { path: "result.md", content: "正文" } })
      , event(3, "done-3", { executorId: "native", eventType: "tool.finished", title: "write_file", status: "completed", output: "已写入 result.md" })
    ]);
    expect(entries.filter((entry) => entry.type === "label")).toHaveLength(1);
    expect(entries.some((entry) => entry.type === "label" && entry.tools.some((tool) => tool.preview))).toBe(false);
  });

  it("参数还没生成完时保留一行占位，带累计参数", () => {
    const [entry] = labelEntries([
      progress(1, "preview-1", "tool.preview", 'write_file {"path":"res', {
        eventType: "tool.preview",
        title: "write_file",
        command: '{"path":"res'
      })
    ]);
    if (entry?.type !== "label") return;
    expect(entry.tools[0]?.preview).toBe(true);
    expect(entry.tools[0]?.args).toBe('{"path":"res');
    expect(entry.tools[0]?.status).toBe("running");
  });

  it("连续的参数增量只保留最新一行占位", () => {
    const entries = collectEntries([
      progress(1, "preview-1", "tool.preview", 'write_file {"path":"a"', {
        eventType: "tool.preview",
        title: "write_file",
        command: '{"path":"a"'
      }),
      progress(2, "preview-2", "tool.preview", 'write_file {"path":"a","content":"x"', {
        eventType: "tool.preview",
        title: "write_file",
        command: '{"path":"a","content":"x"'
      })
    ]);
    const labels = entries.filter((entry) => entry.type === "label");
    expect(labels).toHaveLength(1);
    expect(labels[0]?.type === "label" ? labels[0].tools[0]?.args : undefined).toBe('{"path":"a","content":"x"');
  });

  it("工具失败时保留错误码和具体原因", () => {
    const [entry] = labelEntries([
      event(1, "fail-1", { executorId: "native", eventType: "tool.started", title: "shell", input: { command: "python r3.py" } }),
      event(2, "fail-2", {
        executorId: "native",
        eventType: "tool.finished",
        title: "shell",
        output: "Traceback (most recent call last): permission denied",
        status: "failed",
        errorCode: "TOOL_EXEC_FAILED"
      })
    ]);
    if (entry?.type !== "label") return;
    expect(entry.tools[0]?.status).toBe("failed");
    expect(entry.tools[0]?.errorCode).toBe("TOOL_EXEC_FAILED");
    expect(entry.tools[0]?.reason).toContain("permission denied");
  });

  it("运行期错误单独成行，而不是被吞掉", () => {
    const err = event(1, "err-1", { executorId: "native", eventType: "tool.failed" });
    const events: TaskView["events"] = [{
      ...err,
      payload: { kind: "error", message: "工具 shell 失败（TOOL_EXEC_FAILED）：permission denied" }
    }];
    expect(collectEntries(events)).toContainEqual({
      type: "error",
      key: "err:err-1",
      text: "工具 shell 失败（TOOL_EXEC_FAILED）：permission denied"
    });
  });

  it("工具截图作为图片证据进入工具详情", () => {
    const [entry] = labelEntries([
      event(1, "img-start", { executorId: "native", eventType: "tool.started", title: "browser_screenshot" }),
      event(2, "img-done", {
        executorId: "native",
        eventType: "tool.finished",
        title: "browser_screenshot",
        status: "completed",
        images: [{ path: "D:/App/hearth-os/.hearth/tasks/task-1/output/page.png", alt: "网页截图" }]
      })
    ]);
    if (entry?.type !== "label") return;
    expect(entry.tools[0]?.images).toEqual([
      { path: "D:/App/hearth-os/.hearth/tasks/task-1/output/page.png", alt: "网页截图" }
    ]);
  });
});
