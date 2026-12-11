import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { createTestUser, toolCall } from "./helpers";

interface AuditLine {
  event: string;
  tool: string;
  result: string;
  orgId?: string;
  userId?: string;
  durationMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function auditLines(calls: unknown[][]): AuditLine[] {
  return calls.flatMap(([value]) => {
    if (typeof value !== "string") return [];
    try {
      const parsed: unknown = JSON.parse(value);
      if (!isRecord(parsed) || parsed.event !== "audit" || typeof parsed.tool !== "string") return [];
      return [parsed as unknown as AuditLine];
    } catch {
      return [];
    }
  });
}

describe("Step 17 audit integration", () => {
  it("writes an audit line for a real MCP tool call and its returned error", async () => {
    const admin = await createTestUser();
    const member = await createTestUser();
    await env.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?")
      .bind(member.organizationId, member.id)
      .run();

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const adminResponse = await toolCall(admin.token, "list_company_members");
      expect(adminResponse.status).toBe(200);
      await adminResponse.text();

      const adminLine = auditLines(logSpy.mock.calls).find(
        (line) => line.tool === "list_company_members" && line.userId === admin.id,
      );
      expect(adminLine).toMatchObject({
        event: "audit",
        tool: "list_company_members",
        result: "ok",
        orgId: admin.organizationId,
        userId: admin.id,
      });
      expect(typeof adminLine?.durationMs).toBe("number");

      logSpy.mockClear();
      const memberResponse = await toolCall(member.token, "list_company_members");
      expect(memberResponse.status).toBe(200);
      expect(await memberResponse.text()).toContain("FORBIDDEN");

      const memberLine = auditLines(logSpy.mock.calls).find(
        (line) => line.tool === "list_company_members" && line.userId === member.id,
      );
      expect(memberLine).toMatchObject({
        event: "audit",
        tool: "list_company_members",
        result: "denied",
        orgId: member.organizationId,
        userId: member.id,
      });
    } finally {
      logSpy.mockRestore();
    }
  });
});
