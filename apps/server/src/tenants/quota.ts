import { createHash, randomBytes } from "node:crypto";

export const TENANT_SCOPES = [
  "observability:read",
  "workers:write",
  "runs:write",
  "admin"
] as const;

export type TenantScope = (typeof TENANT_SCOPES)[number];

export interface TenantQuota {
  maxConcurrency: number;
  maxTokensPerDay: number;
  maxUsdPerDay: number;
}

export interface TenantRecord {
  id: string;
  name: string;
  quota: TenantQuota;
  createdAt: string;
}

export interface TenantUsage {
  concurrency: number;
  tokensToday: number;
  usdToday: number;
  day: string;
}

export interface TenantContext {
  tenantId: string;
  scopes: TenantScope[];
}

export interface AuditRecord {
  at: string;
  tenantId: string;
  action: string;
  allowed: boolean;
  detail: string;
}

export class TenantError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "TenantError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function today(clock: () => Date): string {
  return clock().toISOString().slice(0, 10);
}

export class TenantRegistry {
  private readonly clock: () => Date;
  private readonly tenants = new Map<string, TenantRecord>();
  private readonly tokens = new Map<string, { tenantId: string; scopes: TenantScope[] }>();
  private readonly usage = new Map<string, TenantUsage>();
  private readonly audit: AuditRecord[] = [];

  constructor(options: { clock?: () => Date; defaultTenant?: TenantRecord } = {}) {
    this.clock = options.clock ?? (() => new Date());
    const local = options.defaultTenant ?? {
      id: "local",
      name: "Local owner",
      quota: { maxConcurrency: 2, maxTokensPerDay: 1_000_000, maxUsdPerDay: 10 },
      createdAt: this.clock().toISOString()
    };
    this.tenants.set(local.id, local);
    this.usage.set(local.id, { concurrency: 0, tokensToday: 0, usdToday: 0, day: today(this.clock) });
  }

  createTenant(input: { id: string; name?: string; quota?: Partial<TenantQuota> }): TenantRecord {
    if (this.tenants.has(input.id)) throw new TenantError("TENANT_EXISTS", "租户已存在", 409);
    if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(input.id)) throw new TenantError("TENANT_INVALID", "租户 ID 必须是 2-32 位小写字母数字", 400);
    const record: TenantRecord = {
      id: input.id,
      name: input.name ?? input.id,
      quota: {
        maxConcurrency: input.quota?.maxConcurrency ?? 1,
        maxTokensPerDay: input.quota?.maxTokensPerDay ?? 100_000,
        maxUsdPerDay: input.quota?.maxUsdPerDay ?? 1
      },
      createdAt: this.clock().toISOString()
    };
    this.tenants.set(record.id, record);
    this.usage.set(record.id, { concurrency: 0, tokensToday: 0, usdToday: 0, day: today(this.clock) });
    return { ...record };
  }

  /** Returns the plaintext token exactly once; only its SHA-256 hash is retained. */
  issueToken(tenantId: string, scopes: TenantScope[]): { token: string; tenantId: string; scopes: TenantScope[] } {
    if (!this.tenants.has(tenantId)) throw new TenantError("TENANT_NOT_FOUND", "租户不存在", 404);
    if (scopes.length === 0) throw new TenantError("SCOPE_REQUIRED", "至少需要一个 scope", 400);
    const token = `hearth_${randomBytes(24).toString("base64url")}`;
    this.tokens.set(hashToken(token), { tenantId, scopes: [...scopes] });
    this.recordAudit(tenantId, "token.issue", true, scopes.join(","));
    return { token, tenantId, scopes: [...scopes] };
  }

  authorize(authorization: string | undefined, scope: TenantScope): TenantContext {
    const token = authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
    if (!token) {
      const local = this.tenants.get("local");
      if (local) {
        this.recordAudit("local", `auth.${scope}`, true, "local-bypass");
        return { tenantId: "local", scopes: [...TENANT_SCOPES] };
      }
      throw new TenantError("TOKEN_REQUIRED", "缺少 API token", 401);
    }
    const entry = this.tokens.get(hashToken(token));
    if (!entry) {
      this.recordAudit("unknown", "token.reject", false, "unknown token");
      throw new TenantError("TOKEN_INVALID", "API token 无效", 401);
    }
    if (!entry.scopes.includes(scope) && !entry.scopes.includes("admin")) {
      this.recordAudit(entry.tenantId, `auth.${scope}`, false, "missing scope");
      throw new TenantError("SCOPE_FORBIDDEN", `缺少 scope：${scope}`, 403);
    }
    this.recordAudit(entry.tenantId, `auth.${scope}`, true, "token");
    return { tenantId: entry.tenantId, scopes: [...entry.scopes] };
  }

  acquire(tenantId: string): TenantUsage {
    const usage = this.usageFor(tenantId);
    const tenant = this.requireTenant(tenantId);
    if (usage.concurrency >= tenant.quota.maxConcurrency) {
      this.recordAudit(tenantId, "quota.concurrency", false, `${usage.concurrency}/${tenant.quota.maxConcurrency}`);
      throw new TenantError("QUOTA_CONCURRENCY", "并发配额已用尽", 429);
    }
    usage.concurrency += 1;
    this.recordAudit(tenantId, "quota.acquire", true, `${usage.concurrency}/${tenant.quota.maxConcurrency}`);
    return { ...usage };
  }

  release(tenantId: string): void {
    const usage = this.usageFor(tenantId);
    usage.concurrency = Math.max(0, usage.concurrency - 1);
  }

  recordUsage(tenantId: string, input: { tokens?: number; usd?: number }): TenantUsage {
    const usage = this.usageFor(tenantId);
    const tenant = this.requireTenant(tenantId);
    usage.tokensToday += Math.max(0, input.tokens ?? 0);
    usage.usdToday += Math.max(0, input.usd ?? 0);
    const overTokens = usage.tokensToday > tenant.quota.maxTokensPerDay;
    const overUsd = usage.usdToday > tenant.quota.maxUsdPerDay;
    this.recordAudit(tenantId, "quota.usage", !overTokens && !overUsd, `${usage.tokensToday} tokens / $${usage.usdToday.toFixed(4)}`);
    if (overUsd && (input.usd ?? 0) > 0) throw new TenantError("QUOTA_USD", "每日 USD 配额已用尽", 429);
    if (overTokens) throw new TenantError("QUOTA_TOKENS", "每日 token 配额已用尽", 429);
    if (overUsd) throw new TenantError("QUOTA_USD", "每日 USD 配额已用尽", 429);
    return { ...usage };
  }

  usageFor(tenantId: string): TenantUsage {
    const existing = this.usage.get(tenantId);
    if (!existing) throw new TenantError("TENANT_NOT_FOUND", "租户不存在", 404);
    if (existing.day !== today(this.clock)) {
      existing.day = today(this.clock);
      existing.tokensToday = 0;
      existing.usdToday = 0;
    }
    return existing;
  }

  listTenants(): TenantRecord[] {
    return [...this.tenants.values()].map((tenant) => ({ ...tenant, quota: { ...tenant.quota } }));
  }

  auditLog(): AuditRecord[] {
    return this.audit.map((record) => ({ ...record }));
  }

  private requireTenant(tenantId: string): TenantRecord {
    const tenant = this.tenants.get(tenantId);
    if (!tenant) throw new TenantError("TENANT_NOT_FOUND", "租户不存在", 404);
    return tenant;
  }

  private recordAudit(tenantId: string, action: string, allowed: boolean, detail: string): void {
    this.audit.push({ at: this.clock().toISOString(), tenantId, action, allowed, detail });
  }
}
