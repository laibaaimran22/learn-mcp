import type { DatabaseClient } from "./database";

/**
 * Anything a tool may run queries through. The Worker implementation opens a
 * pooled Postgres transaction; tests supply an in-memory recorder.
 */
export interface TenantDatabase {
  transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T>;
}

/**
 * Which database serves a company. Shared tenants live together in Neon behind
 * row-level security; an enterprise tenant gets its own Neon branch, reached
 * through a second Hyperdrive config.
 */
export type TenantTier = "shared" | "enterprise";

export const TENANT_TIERS: readonly TenantTier[] = ["shared", "enterprise"];

export const DEFAULT_TENANT_TIER: TenantTier = "shared";

/**
 * The single shape every tenant decision uses. `tier` is resolved on the server
 * from the company record at request time, never read from a tool argument.
 */
export interface TenantContext {
  orgId: string;
  userId: string;
  role: string;
  tier: TenantTier;
}

export class TenantContextMissingError extends Error {
  readonly code = "TENANT_CONTEXT_MISSING";

  constructor() {
    super("The authenticated company context is missing.");
  }
}

/**
 * Returns true when the value is a non-null object (not an array, not null).
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Narrows an unverified template value to a tier. Anything we do not recognise
 * stays on the shared database, which is the narrower blast radius.
 */
export function normalizeTenantTier(value: unknown): TenantTier {
  return value === "enterprise" ? "enterprise" : DEFAULT_TENANT_TIER;
}

/**
 * Turns a server-resolved authorization object into a tenant context.
 *
 * The authorization object is built in `index.ts` from the verified access
 * token plus a fresh membership read, so this function never trusts the model.
 * Callers that hold only a `{ organizationId, userId }` (tests, or a future
 * non-tenant tool) get the conservative shared tier and the member role.
 */
export function resolveTenantFromAuthorization(authorization: {
  organizationId?: unknown;
  userId?: unknown;
  role?: unknown;
  tier?: unknown;
}): TenantContext {
  const organizationId = authorization.organizationId;
  if (typeof organizationId !== "string" || organizationId.trim().length === 0) {
    throw new TenantContextMissingError();
  }

  const userId = authorization.userId;
  if (typeof userId !== "string" || userId.trim().length === 0) {
    throw new TenantContextMissingError();
  }

  return {
    orgId: organizationId,
    userId,
    role: typeof authorization.role === "string" ? authorization.role : "member",
    tier: normalizeTenantTier(authorization.tier),
  };
}

/**
 * Reads the authorization context that `requireMcpAuth` attached to the MCP
 * request. This is the MCP protocol's auth info, not a tool argument.
 */
function verifiedAuthorizationContext(context: unknown): Record<string, unknown> {
  const authInfo = isRecord(context) && isRecord(context.http)
    ? context.http.authInfo
    : isRecord(context)
      ? context.authInfo
      : undefined;
  if (!isRecord(authInfo) || !isRecord(authInfo.extra)) {
    throw new Error("Authenticated request context is unavailable.");
  }
  const authorizationContext = authInfo.extra.authorizationContext;
  if (!isRecord(authorizationContext)) {
    throw new Error("Verified organization membership context is unavailable.");
  }
  return authorizationContext;
}

/**
 * Resolves the tenant context ({ orgId, userId, role, tier }) from the verified
 * authentication token. This is the single source of truth for which company a
 * request belongs to — never from tool arguments or model output.
 */
export function resolveTenant(context: unknown): TenantContext {
  return resolveTenantFromAuthorization(verifiedAuthorizationContext(context));
}

/**
 * Builds a tenant-scoped key from an already-verified company id.
 *
 * Every cache, Durable Object and job key goes through here so that one
 * company's data can never be addressed with another company's identity:
 * `org:<orgId>:settings`, `org:<orgId>:user:<userId>`.
 */
export function tenantKeyForOrganization(organizationId: string, ...parts: string[]): string {
  if (typeof organizationId !== "string" || organizationId.trim().length === 0) {
    throw new TenantContextMissingError();
  }
  return ["org", organizationId, ...parts].join(":");
}

/**
 * Generates a tenant-scoped key for Workers KV, Durable Object naming, cache
 * entries, or any identifier that must be unique per company.
 */
export function tenantKey(context: unknown, ...parts: string[]): string {
  return tenantKeyForOrganization(resolveTenant(context).orgId, ...parts);
}

/**
 * Generates a tenant-scoped Durable Object name for per-company, per-user
 * state: draft orders, rate limits, quotas, scroll positions.
 */
export function tenantObjectName(context: unknown): string {
  const tenant = resolveTenant(context);
  if (tenant.userId.length === 0) {
    throw new TenantContextMissingError();
  }
  return tenantKeyForOrganization(tenant.orgId, "user", tenant.userId);
}

/**
 * Carries the company and user identity with every background message,
 * Workflow run, task, and event. The handler re-checks membership and role
 * before touching data, never trusting the values captured when the work
 * began (book lesson 19.14).
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

/**
 * Runs `work` inside one transaction whose tenant is the company from the
 * verified token, never from tool arguments.
 *
 * `set_config(..., true)` makes the setting transaction-local, so a pooled
 * connection cannot carry one company's tenant into the next request
 * (book lesson 19.9). Every row-level security policy reads this setting.
 */
export async function forTenant<T>(
  database: TenantDatabase,
  organizationId: string,
  work: (client: DatabaseClient) => Promise<T>,
): Promise<T> {
  if (typeof organizationId !== "string" || organizationId.trim().length === 0) {
    throw new TenantContextMissingError();
  }

  return database.transaction(async (client) => {
    // Parameter, not string interpolation, and local to this transaction.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [organizationId]);
    return work(client);
  });
}
