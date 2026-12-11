import { describe, expect, it, vi } from "vitest";
import { audit, withAudit } from "../src/audit";

describe("Step 17 audit logging", () => {
  it("audit() emits a JSON line with safe fields only", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      audit({ tool: "update_company_settings", orgId: "org-1", userId: "user-1", result: "ok", durationMs: 42 });
      expect(logSpy).toHaveBeenCalledTimes(1);
      const line = String(logSpy.mock.calls[0][0]);
      const parsed = JSON.parse(line);
      expect(parsed.event).toBe("audit");
      expect(parsed.tool).toBe("update_company_settings");
      expect(parsed.result).toBe("ok");
      expect(parsed.durationMs).toBe(42);
      expect(parsed.orgId).toBe("org-1");
      expect(parsed.userId).toBe("user-1");
      expect(parsed.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("audit() never includes secrets or connection strings", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      audit({
        tool: "test_tool",
        orgId: "org-1",
        userId: "user-1",
        result: "ok",
        durationMs: 1,
        detail: "operation completed",
      });
      const line = String(logSpy.mock.calls[0][0]);
      // Ensure no common secret patterns leak
      expect(line).not.toMatch(/npg_/);
      expect(line).not.toMatch(/postgresql:\/\//);
      expect(line).not.toMatch(/BETTER_AUTH_SECRET/i);
      expect(line).not.toMatch(/CONFIRMATION_HMAC/i);
      // Ensure detail is included but not expanded
      expect(line).toContain("operation completed");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("audit() omits optional fields when not provided", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      audit({ tool: "read_tool", result: "ok", durationMs: 5 });
      const line = String(logSpy.mock.calls[0][0]);
      const parsed = JSON.parse(line);
      expect(parsed.tool).toBe("read_tool");
      expect(parsed.orgId).toBeUndefined();
      expect(parsed.userId).toBeUndefined();
      expect(parsed.requestId).toBeUndefined();
      expect(parsed.detail).toBeUndefined();
    } finally {
      logSpy.mockRestore();
    }
  });

  it("withAudit() records ok result and returns the value", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const result = await withAudit("my_tool", {}, async () => "hello");
      expect(result).toBe("hello");
      expect(logSpy).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(String(logSpy.mock.calls[0][0]));
      expect(parsed.result).toBe("ok");
      expect(parsed.tool).toBe("my_tool");
      expect(parsed.durationMs).toBeGreaterThanOrEqual(0);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("withAudit() records error result and re-throws", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(
        withAudit("failing_tool", {}, async () => {
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      expect(logSpy).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(String(logSpy.mock.calls[0][0]));
      expect(parsed.result).toBe("error");
      expect(parsed.tool).toBe("failing_tool");
      expect(parsed.detail).toBe("boom");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("withAudit() records a returned tool error instead of ok", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await withAudit("returned_error", {}, async () => ({
        isError: true,
        structuredContent: { error: "QUERY_FAILED", message: "The query failed." },
      }));
      expect(logSpy).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(String(logSpy.mock.calls[0][0]));
      expect(parsed.result).toBe("error");
      expect(parsed.detail).toBe("The query failed.");
    } finally {
      logSpy.mockRestore();
    }
  });
});