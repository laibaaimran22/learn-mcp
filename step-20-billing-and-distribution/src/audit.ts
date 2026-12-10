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
  context: any,
  fn: () => Promise<T>,
): Promise<T> {
  const start = Date.now();
  const orgId =
    typeof context?.http?.authInfo?.extra?.authorizationContext?.organizationId === "string"
      ? context.http.authInfo.extra.authorizationContext.organizationId
      : undefined;
  const userId =
    typeof context?.http?.authInfo?.extra?.authorizationContext?.userId === "string"
      ? context.http.authInfo.extra.authorizationContext.userId
      : undefined;
  try {
    const result = await fn();
    audit({ tool, orgId, userId, result: "ok", durationMs: Date.now() - start });
    return result;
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
