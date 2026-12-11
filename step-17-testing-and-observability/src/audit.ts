// Structured audit logging for tool calls.
//
// Workers logs (wrangler tail / dashboard) are the store. We emit one JSON
// line per call with who/what/when/result, and deliberately never include
// secrets, tokens, connection strings or full personal data (phone numbers,
// full customer records). Arguments are summarized, not dumped.

export interface AuditEntry {
  tool: string;
  orgId?: string;
  userId?: string;
  result: "ok" | "error" | "denied" | "confirmation_required";
  durationMs: number;
  requestId?: string;
  detail?: string;
}

type AuditResult = AuditEntry["result"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Reads the verified company and user from the MCP server context. */
function auditIdentity(context: unknown): { orgId?: string; userId?: string } {
  if (!isRecord(context)) return {};
  const http = isRecord(context.http) ? context.http : undefined;
  const authInfo = http && isRecord(http.authInfo)
    ? http.authInfo
    : isRecord(context.authInfo)
      ? context.authInfo
      : undefined;
  const extra = authInfo && isRecord(authInfo.extra) ? authInfo.extra : undefined;
  const authorizationContext =
    extra && isRecord(extra.authorizationContext) ? extra.authorizationContext : undefined;

  return {
    orgId: typeof authorizationContext?.organizationId === "string"
      ? authorizationContext.organizationId
      : undefined,
    userId: typeof authorizationContext?.userId === "string"
      ? authorizationContext.userId
      : undefined,
  };
}

/**
 * Tool handlers report expected failures as results, not exceptions. Read the
 * result so an error is not logged as `ok`.
 */
function auditOutcome(value: unknown): { result: AuditResult; detail?: string } {
  if (!isRecord(value)) return { result: "ok" };

  const structured = isRecord(value.structuredContent) ? value.structuredContent : undefined;
  if (structured?.status === "confirmation_required") {
    return {
      result: "confirmation_required",
      detail: typeof structured.message === "string" ? structured.message : undefined,
    };
  }

  if (value.isError === true) {
    const code = typeof structured?.error === "string" ? structured.error : "TOOL_ERROR";
    const message = typeof structured?.message === "string" ? structured.message : code;
    return {
      result: code === "FORBIDDEN" ? "denied" : "error",
      detail: message,
    };
  }

  return { result: "ok" };
}

export function audit(entry: AuditEntry): void {
  // Avoid logging any field that could carry a secret or PII.
  const safe: Record<string, unknown> = {
    event: "audit",
    tool: entry.tool,
    result: entry.result,
    durationMs: entry.durationMs,
    ts: new Date().toISOString(),
  };
  if (entry.orgId) safe.orgId = entry.orgId;
  if (entry.userId) safe.userId = entry.userId;
  if (entry.requestId) safe.requestId = entry.requestId;
  if (entry.detail) safe.detail = entry.detail;
  console.log(JSON.stringify(safe));
}

export async function withAudit<T>(
  tool: string,
  context: unknown,
  fn: () => Promise<T>,
): Promise<T> {
  const start = Date.now();
  const { orgId, userId } = auditIdentity(context);
  try {
    const value = await fn();
    const outcome = auditOutcome(value);
    audit({
      tool,
      orgId,
      userId,
      result: outcome.result,
      durationMs: Date.now() - start,
      detail: outcome.detail,
    });
    return value;
  } catch (error) {
    audit({
      tool,
      orgId,
      userId,
      result: "error",
      durationMs: Date.now() - start,
      detail: error instanceof Error ? error.message : "unknown",
    });
    throw error;
  }
}
