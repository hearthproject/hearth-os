import { describe, expect, it } from "vitest";
import { TenantError, TenantRegistry } from "./quota.ts";

describe("tenant tokens and quotas", () => {
  it("enforces token scopes and never returns the stored token", () => {
    const registry = new TenantRegistry();
    const tenant = registry.createTenant({ id: "acme", name: "Acme", quota: { maxConcurrency: 1 } });
    expect(tenant.id).toBe("acme");
    const issued = registry.issueToken("acme", ["observability:read"]);
    expect(issued.token).toMatch(/^hearth_/);

    expect(registry.authorize(`Bearer ${issued.token}`, "observability:read").tenantId).toBe("acme");
    try {
      registry.authorize(`Bearer ${issued.token}`, "workers:write");
      throw new Error("expected forbidden");
    } catch (error) {
      expect(error).toBeInstanceOf(TenantError);
      expect((error as TenantError).statusCode).toBe(403);
    }
    expect(registry.authorize(undefined, "observability:read").tenantId).toBe("local");
    expect(() => registry.authorize("Bearer nope", "observability:read")).toThrow("API token 无效");
  });

  it("returns 429 when concurrency or daily usage exceeds the quota", () => {
    const registry = new TenantRegistry();
    registry.createTenant({ id: "acme", quota: { maxConcurrency: 1, maxTokensPerDay: 1000, maxUsdPerDay: 1 } });
    registry.acquire("acme");
    expect(() => registry.acquire("acme")).toThrow("并发配额已用尽");
    registry.release("acme");
    expect(registry.acquire("acme").concurrency).toBe(1);

    expect(() => registry.recordUsage("acme", { tokens: 1200 })).toThrow("每日 token 配额已用尽");
    expect(() => registry.recordUsage("acme", { usd: 2 })).toThrow("每日 USD 配额已用尽");
  });

  it("keeps an audit trail for token and quota decisions", () => {
    const registry = new TenantRegistry();
    registry.createTenant({ id: "acme", quota: { maxConcurrency: 1 } });
    const token = registry.issueToken("acme", ["workers:write"]);
    registry.authorize(`Bearer ${token.token}`, "workers:write");
    expect(() => registry.authorize(`Bearer ${token.token}`, "admin")).toThrow();
    expect(registry.auditLog().map((item) => `${item.action}:${item.allowed}`)).toEqual([
      "token.issue:true",
      "auth.workers:write:true",
      "auth.admin:false"
    ]);
  });
});
