import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTestUser, toolCall } from "./helpers";

describe("Step 07 authorization", () => {
  it("lets an authenticated admin list members of their organization", async () => {
    const admin = await createTestUser();
    const response = await toolCall(admin.token, "list_company_members");

    expect(response.status).toBe(200);
    const bodyText = await response.text();
    expect(bodyText).toContain(admin.email);
    expect(bodyText).toContain("admin");
  });

  it("denies an authenticated normal member with a 403-style error", async () => {
    const member = await createTestUser();
    await env.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?")
      .bind(member.organizationId, member.id)
      .run();

    const response = await toolCall(member.token, "list_company_members");
    const bodyText = await response.text();
    expect(response.status).toBe(200);
    expect(bodyText).toContain("403 Forbidden");
    expect(bodyText).toContain("FORBIDDEN");
  });

  it("rejects unauthenticated business-tool requests before database access", async () => {
    const response = await toolCall(undefined, "answer_inventory_question", {
      question: "monthly_revenue",
    });
    expect(response.status).toBe(401);
  });
});
