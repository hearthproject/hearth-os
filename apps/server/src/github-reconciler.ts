import type { EffectRecord } from "@hearth/core";
import type { EffectReconciler, ReconcileCheckResult } from "./reconcile.ts";
import { runCommand, type CommandRunner } from "./github.ts";

interface PullRequestListEntry {
  number: number;
  url: string;
  state: string;
  headRefOid: string;
}

function targetString(effect: EffectRecord, key: string): string {
  const value = effect.target?.[key];
  if (typeof value !== "string" || !value) throw new Error(`effect target 缺少 ${key}`);
  return value;
}

function parseJson<T>(stdout: string): T {
  return JSON.parse(stdout) as T;
}

/**
 * Remote reconciler for GitHub effects. It answers the only question the
 * reconcile plane needs: did the remote side actually accept this action?
 */
export class GitHubReconciler implements EffectReconciler {
  private readonly run: CommandRunner;

  constructor(run: CommandRunner = runCommand) {
    this.run = run;
  }

  async check(effect: EffectRecord): Promise<ReconcileCheckResult> {
    if (effect.kind === "github.publish-pr") return this.checkPullRequest(effect);
    if (effect.kind === "github.comment") return this.checkComment(effect);
    return { status: "unknown", reason: `没有 ${effect.kind} 的远端核对规则` };
  }

  private async checkPullRequest(effect: EffectRecord): Promise<ReconcileCheckResult> {
    const repo = targetString(effect, "repo");
    const branch = targetString(effect, "branch");
    const expectedCommit = targetString(effect, "expectedCommit");
    const listed = await this.run(
      "gh",
      ["pr", "list", "--repo", repo, "--head", branch, "--state", "all", "--limit", "20", "--json", "number,url,state,headRefOid"],
      { timeoutMs: 60_000 }
    );
    const pullRequests = parseJson<PullRequestListEntry[]>(listed.stdout.trim() || "[]");
    if (pullRequests.length === 0) return { status: "absent" };
    const matching = pullRequests.find((pull) => pull.headRefOid === expectedCommit);
    if (!matching) {
      return {
        status: "conflicting",
        reason: `分支 ${branch} 上存在 PR，但 head 与本次提交 ${expectedCommit.slice(0, 12)} 不一致`
      };
    }
    return {
      status: "committed",
      providerRef: matching.url,
      receipt: { number: matching.number, url: matching.url, state: matching.state, headRefOid: matching.headRefOid }
    };
  }

  private async checkComment(effect: EffectRecord): Promise<ReconcileCheckResult> {
    const repo = targetString(effect, "repo");
    const pull = Number(effect.target?.pull);
    if (!Number.isInteger(pull) || pull <= 0) return { status: "unknown", reason: "effect target 缺少 pull" };
    const marker = `<!-- hearth-effect:${effect.idempotencyKey} -->`;
    const listed = await this.run(
      "gh",
      ["api", `repos/${repo}/issues/${pull}/comments`, "--paginate", "--jq", ".[].body"],
      { timeoutMs: 60_000 }
    );
    const matching = listed.stdout.includes(marker);
    if (!matching) return { status: "absent" };
    return {
      status: "committed",
      receipt: { pull, matchedMarker: true }
    };
  }
}
