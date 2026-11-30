import { describe, expect, it } from "vitest";
import {
  buildEpisodes,
  redactTrajectorySecrets,
  serializeJsonl,
  toDpo,
  toSft,
  validateDpo,
  validateSft,
  type EventEnvelopeLike
} from "./trajectory-export.ts";

function event(seq: number, type: string, payload: unknown): EventEnvelopeLike {
  return {
    seq,
    type,
    taskId: "task-1",
    payload,
    createdAt: "2026-11-29T00:00:00.000Z"
  };
}

describe("trajectory export", () => {
  it("redacts tokens, emails and bearer headers", () => {
    const redacted = redactTrajectorySecrets("key sk-abcdefghijklmnop mail a@b.com auth Bearer abcdefghijklmnop");
    expect(redacted).not.toContain("sk-abcdefghijklmnop");
    expect(redacted).not.toContain("a@b.com");
    expect(redacted).not.toContain("Bearer abcdefghijklmnop");
  });

  it("builds episode steps with reward and done flags", () => {
    const events = [
      event(1, "task.created", { goal: "修复构建" }),
      event(2, "assistant.message", { text: "先看日志" }),
      event(3, "tool.finished", { call: { name: "shell", arguments: { command: "npm test" } }, result: { content: "2 failed" } }),
      event(4, "run.finished", { status: "failed" })
    ];
    const episodes = buildEpisodes(events);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.goal).toBe("修复构建");
    expect(episodes[0]!.steps).toHaveLength(1);
    expect(episodes[0]!.steps[0]!.action.tool).toBe("shell");
    expect(episodes[0]!.steps[0]!.reward).toBe(-1);
    expect(episodes[0]!.steps[0]!.done).toBe(true);
    expect(validateSft(toSft(episodes))).toEqual([]);
  });

  it("does not invent DPO pairs without an explicit preference event", () => {
    const events = [event(1, "task.created", { goal: "写邮件" }), event(2, "assistant.message", { text: "草稿" })];
    expect(toDpo(events)).toEqual([]);
    expect(validateDpo([])).toEqual([]);
  });

  it("emits a DPO pair from task.preference and validates it", () => {
    const events = [event(1, "task.preference", { prompt: "写邮件", chosen: "正式版", rejected: "口语版" })];
    const rows = toDpo(events);
    expect(rows).toHaveLength(1);
    expect(validateDpo(rows)).toEqual([]);
    expect(serializeJsonl(rows).trim().split("\n")).toHaveLength(1);
  });
});
