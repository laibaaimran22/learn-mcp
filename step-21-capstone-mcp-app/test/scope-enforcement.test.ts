import { describe, expect, it } from "vitest";
import { createTestUser, toolCall } from "./helpers";

const WRITE_SCOPE_TOOLS = [
  "add_policy_document",
  "add_to_draft",
  "generate_inventory_report",
  "start_inventory_report",
] as const;

function minimalArgs(name: string): Record<string, unknown> {
  switch (name) {
    case "add_policy_document":
      return { documentId: "doc-1", title: "t", content: "body" };
    case "add_to_draft":
      return { customerId: "c-1", orderDate: "2026-01-01", productId: "p-1", quantity: 1 };
    case "generate_inventory_report":
    case "start_inventory_report":
      return { year: 2025 };
    default:
      return {};
  }
}

function hasResult(bodyText: string): boolean {
  try {
    const parsed = JSON.parse(bodyText) as { result?: unknown };
    return parsed.result !== undefined;
  } catch {
    return false;
  }
}

describe("Step 17 scope enforcement (mcp:write OR mcp:admin)", () => {
  it("rejects a caller with neither mcp:write nor mcp:admin for each approved write tool", async () => {
    const user = await createTestUser({ scopes: "openid offline_access mcp:read" });

    for (const name of WRITE_SCOPE_TOOLS) {
      const response = await toolCall(user.token, name, minimalArgs(name));
      const bodyText = await response.text();
      expect(response.status, `${name} should be forbidden`).toBe(403);
      expect(bodyText, `${name} should be scope-rejected`).toContain("insufficient_scope");
    }
  }, 30000);

  for (const scope of ["mcp:write", "mcp:admin"] as const) {
    it(`allows a caller holding only ${scope} for each approved write tool`, async () => {
      const user = await createTestUser({ scopes: `openid offline_access mcp:read ${scope}` });

      for (const name of WRITE_SCOPE_TOOLS) {
        const response = await toolCall(user.token, name, minimalArgs(name));
        const bodyText = await response.text();
        expect(response.status, `${name} should reach the handler`).toBe(200);
        expect(bodyText, `${name} should not be scope-rejected`).not.toContain("insufficient_scope");
        expect(hasResult(bodyText), `${name} should return a JSON-RPC result`).toBe(true);

        if (name === "add_to_draft") {
          expect(bodyText).toContain("draftId");
        } else if (name === "generate_inventory_report") {
          expect(bodyText).toContain("Report started");
        } else if (name === "start_inventory_report") {
          expect(bodyText).toContain("Report started");
        }
      }
    }, 30000);
  }
});