import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { auth, MCP_RESOURCE } from "../../src/auth";
import { createTestUser, responseBody, structuredContent, toolCall } from "../helpers";

/**
 * Members administration against the real Better Auth adapter and the real D1
 * tables, not a mock: the tool has an OAuth token, while the invitation is
 * accepted on a signed-in page. These tests are the boundary between the two.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type SignedUp = { id: string; email: string; cookie: string };

function emailFor(label: string): string {
  return `${label}-${crypto.randomUUID()}@example.test`;
}

async function signUp(email: string): Promise<SignedUp> {
  const response = await exports.default.fetch(
    new Request(new URL("/api/auth/sign-up/email", MCP_RESOURCE), {
      method: "POST",
      headers: { "content-type": "application/json", origin: new URL(MCP_RESOURCE).origin },
      body: JSON.stringify({ name: `Test ${email}`, email, password: "step08-test-password-123" }),
    }),
  );
  if (!response.ok) throw new Error(`sign-up failed: ${response.status}`);
  const body = (await response.json()) as { user: { id: string; email: string } };
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("sign-up returned no session cookie");
  return { id: body.user.id, email: body.user.email, cookie: setCookie.split(";", 1)[0] };
}

async function addMemberAsAdmin(
  admin: { organizationId: string; sessionCookie: string },
  userId: string,
): Promise<void> {
  await auth.api.addMember({
    body: { userId, organizationId: admin.organizationId, role: "member" },
    headers: new Headers({ cookie: admin.sessionCookie }),
  });
}

async function memberRowCount(organizationId: string, userId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM member WHERE organizationId = ? AND userId = ?",
  )
    .bind(organizationId, userId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

async function callTool(token: string, name: string, args: Record<string, unknown>) {
  const body = (await responseBody(await toolCall(token, name, args))) as {
    result?: { requestState?: string; structuredContent?: Record<string, unknown> };
  };
  const requestState =
    body.result?.requestState ??
    (isRecord(body.result?.structuredContent)
      ? (body.result.structuredContent as Record<string, unknown>).requestState
      : undefined);
  if (typeof requestState === "string") {
    return { inputRequired: true, requestState };
  }
  return body.result?.structuredContent ?? {};
}

describe("Step 07 member administration (real auth tables)", () => {
  it("removes a member by email from the verified company only", async () => {
    const admin = await createTestUser();
    const member = await signUp(emailFor("member"));
    await addMemberAsAdmin(admin, member.id);
    expect(await memberRowCount(admin.organizationId, member.id)).toBe(1);

    const first = await callTool(admin.token, "remove_member", { email: member.email });
    expect(first.inputRequired).toBe(true);
    const payload = await callTool(admin.token, "remove_member", {
      email: member.email,
      confirmationToken: first.requestState,
    });
    expect(payload.removed).toBe(true);
    expect(payload.email).toBe(member.email);
    expect(await memberRowCount(admin.organizationId, member.id)).toBe(0);

    const again = await callTool(admin.token, "remove_member", { email: member.email });
    // Second removal requires a fresh confirmation first.
    expect(again.inputRequired).toBe(true);
  });

  it("will not remove an admin by their own email", async () => {
    const admin = await createTestUser();

    const first = await callTool(admin.token, "remove_member", { email: admin.email });
    expect(first.inputRequired).toBe(true);
    const payload = await callTool(admin.token, "remove_member", {
      email: admin.email,
      confirmationToken: first.requestState,
    });

    expect(payload.error).toBe("INVALID_INPUT");
    expect(await memberRowCount(admin.organizationId, admin.id)).toBe(1);
  });

  it("cannot remove a member of another company by naming their email", async () => {
    const adminA = await createTestUser();
    const adminB = await createTestUser();

    const first = await callTool(adminA.token, "remove_member", { email: adminB.email });
    expect(first.inputRequired).toBe(true);
    const payload = await callTool(adminA.token, "remove_member", {
      email: adminB.email,
      confirmationToken: first.requestState,
    });

    // The email exists, but not inside company A: no row is touched anywhere.
    expect(payload.error).toBe("MEMBER_NOT_FOUND");
    expect(await memberRowCount(adminB.organizationId, adminB.id)).toBe(1);
  });

  it("records an invitation through the adapter and lets the invitee accept it", async () => {
    const admin = await createTestUser();
    const inviteeEmail = emailFor("invitee");

    const invitation = await callTool(admin.token, "invite_member", { email: inviteeEmail });
    expect(typeof invitation.invitationId).toBe("string");

    const invitee = await signUp(inviteeEmail);
    const page = await exports.default.fetch(
      new Request(new URL(`/accept-invitation?id=${String(invitation.invitationId)}`, MCP_RESOURCE), {
        headers: { cookie: invitee.cookie },
      }),
    );
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Accept invitation");

    const accepted = await exports.default.fetch(
      new Request(new URL("/accept-invitation", MCP_RESOURCE), {
        method: "POST",
        headers: {
          cookie: invitee.cookie,
          origin: new URL(MCP_RESOURCE).origin,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ invitation_id: String(invitation.invitationId) }),
      }),
    );
    expect(accepted.status).toBe(200);
    expect(await memberRowCount(admin.organizationId, invitee.id)).toBe(1);
  });

  it("refuses to show or accept an invitation to a different signed-in user", async () => {
    const admin = await createTestUser();
    const invitation = await callTool(admin.token, "invite_member", { email: emailFor("someone") });

    const page = await exports.default.fetch(
      new Request(new URL(`/accept-invitation?id=${String(invitation.invitationId)}`, MCP_RESOURCE), {
        headers: { cookie: admin.sessionCookie },
      }),
    );
    expect(page.status).toBe(403);

    const accepted = await exports.default.fetch(
      new Request(new URL("/accept-invitation", MCP_RESOURCE), {
        method: "POST",
        headers: {
          cookie: admin.sessionCookie,
          origin: new URL(MCP_RESOURCE).origin,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ invitation_id: String(invitation.invitationId) }),
      }),
    );
    expect(accepted.status).toBe(400);
  });

  it("refuses a user id where the schema now requires an email", async () => {
    const admin = await createTestUser();
    const member = await signUp(emailFor("schema"));
    await addMemberAsAdmin(admin, member.id);

    const body = (await responseBody(
      await toolCall(admin.token, "remove_member", { userId: member.id }),
    )) as { result?: { isError?: boolean } };

    // The input schema is part of the boundary: no user or company id is accepted.
    expect(body.result?.isError).toBe(true);
    expect(await memberRowCount(admin.organizationId, member.id)).toBe(1);
  });

  it("rejects an invitation acceptance with no session", async () => {
    const admin = await createTestUser();
    const invitation = await callTool(admin.token, "invite_member", { email: emailFor("anon") });

    const page = await exports.default.fetch(
      new Request(new URL(`/accept-invitation?id=${String(invitation.invitationId)}`, MCP_RESOURCE)),
    );

    expect(page.status).toBe(401);
  });
});
