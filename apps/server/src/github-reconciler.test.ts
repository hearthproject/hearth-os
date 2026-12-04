import { describe, expect, it } from "vitest";
import type { EffectRecord } from "@hearth/core";
import { GitHubReconciler } from "./github-reconciler.ts";

function effect(overrides: Partial<EffectRecord>): EffectRecord {
  return {
    id: "effect-1",
    taskId: "task-1",
    approvalId: "approval-1",
    kind: "github.publish-pr",
    idempotencyKey: "github-pr:acme/repo#hearth/t1@abc",
    status: "uncertain",
    target: {
      repo: "acme/repo",
      branch: "hearth/t1",
      expectedCommit: "a".repeat(40)
    },
    receipt: null,
    error: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides
  };
}

describe("GitHubReconciler", () => {
  it("reports a PR at the expected head as committed", async () => {
    const reconciler = new GitHubReconciler(async () => ({
      stdout: JSON.stringify([
        { number: 7, url: "https://github.com/acme/repo/pull/7", state: "OPEN", headRefOid: "a".repeat(40) }
      ]),
      stderr: ""
    }));
    const result = await reconciler.check(effect({}));
    expect(result.status).toBe("committed");
    if (result.status === "committed") expect(result.providerRef).toContain("/pull/7");
  });

  it("reports absence when no PR exists", async () => {
    const reconciler = new GitHubReconciler(async () => ({ stdout: "[]", stderr: "" }));
    expect((await reconciler.check(effect({}))).status).toBe("absent");
  });

  it("flags a PR whose head moved", async () => {
    const reconciler = new GitHubReconciler(async () => ({
      stdout: JSON.stringify([
        { number: 7, url: "https://github.com/acme/repo/pull/7", state: "OPEN", headRefOid: "b".repeat(40) }
      ]),
      stderr: ""
    }));
    expect((await reconciler.check(effect({}))).status).toBe("conflicting");
  });

  it("finds the marked review comment", async () => {
    const reconciler = new GitHubReconciler(async () => ({
      stdout: JSON.stringify([
        { body: "looks good", html_url: "https://github.com/acme/repo/pull/7#issuecomment-1" },
        { body: `review\n\n<!-- hearth-effect:github-pr:acme/repo#hearth/t1@abc -->`, html_url: "https://github.com/acme/repo/pull/7#issuecomment-2" }
      ]),
      stderr: ""
    }));
    const result = await reconciler.check(effect({
      kind: "github.comment",
      target: { repo: "acme/repo", pull: 7, headSha: "a".repeat(40) }
    }));
    expect(result.status).toBe("committed");
  });
});
