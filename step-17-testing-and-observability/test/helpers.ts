import { auth, MCP_RESOURCE } from "../src/auth";
import { env, exports } from "cloudflare:workers";

export type TestUser = {
  id: string;
  email: string;
  token: string;
  organizationId: string;
  sessionCookie: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export async function createTestUser(options?: { scopes?: string }): Promise<TestUser> {
  const email = `step08-${crypto.randomUUID()}@example.test`;
  const signupResponse = await exports.default.fetch(new Request(new URL("/api/auth/sign-up/email", MCP_RESOURCE), {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(MCP_RESOURCE).origin },
    body: JSON.stringify({ name: `Test ${email}`, email, password: "step04-test-password-123" }),
  }));
  if (!signupResponse.ok) {
    throw new Error(`Better Auth sign-up failed (${signupResponse.status}): ${await signupResponse.text()}`);
  }

  const signupBody: unknown = await signupResponse.json();
  if (!isRecord(signupBody) || !isRecord(signupBody.user) || typeof signupBody.user.id !== "string") {
    throw new Error("Better Auth sign-up response did not include a user ID.");
  }
  const id = signupBody.user.id;

  const organization = await env.DB.prepare("SELECT id FROM organization WHERE slug = ?")
    .bind(`personal-${id}`)
    .first<{ id: string }>();
  if (!organization) throw new Error(`Sign-up did not provision a personal organization for ${id}.`);

  const membership = await env.DB.prepare(
    `SELECT member.role AS role, organization.metadata AS metadata
     FROM member
     INNER JOIN organization ON organization.id = member.organizationId
     WHERE member.userId = ? AND organization.id = ?`,
  )
    .bind(id, organization.id)
    .first<{ role: string; metadata: string | null }>();
  if (!membership) throw new Error(`Sign-up did not provision a membership for ${id}.`);
  if (!membership.metadata?.includes(`"ownerUserId":"${id}"`)) {
    throw new Error(`Personal organization metadata did not identify its owner: ${membership.metadata}`);
  }

  // Select the test organization through Better Auth just as the OAuth page does.
  const setCookie = signupResponse.headers.get("set-cookie");
  const sessionCookie = setCookie?.split(";", 1)[0];
  if (!sessionCookie) throw new Error("Better Auth sign-up did not return a session cookie.");
  const sessionHeaders = new Headers({ cookie: sessionCookie });
  await auth.api.setActiveOrganization({
    headers: sessionHeaders,
    body: { organizationId: organization.id },
  });
  const session = await auth.api.getSession({ headers: sessionHeaders });
  if (session?.session.activeOrganizationId !== organization.id) {
    throw new Error("Better Auth did not persist the selected test organization in the session.");
  }

  // Use Better Auth's configured JWT signer with the verified selected org claim.
  const authContext = await auth.$context;
  const signedToken = await auth.api.signJWT({
    body: {
      payload: {
        sub: id,
        iss: authContext.baseURL,
        aud: MCP_RESOURCE,
        azp: "step08-vitest-client",
        organizationId: session.session.activeOrganizationId,
        scope: options?.scopes ?? "openid offline_access mcp:read mcp:write mcp:admin",
      },
    },
  });

  return { id, email, token: signedToken.token, organizationId: organization.id, sessionCookie };
}

export async function mcpRequest(
  token: string | undefined,
  method: string,
  params: Record<string, unknown>,
  id = 1,
): Promise<Response> {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    host: new URL(MCP_RESOURCE).host,
    "mcp-method": method,
    "mcp-protocol-version": "2026-07-28",
  });
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (typeof params.name === "string") headers.set("mcp-name", params.name);
  return exports.default.fetch(new Request(MCP_RESOURCE, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  }));
}

export async function toolCall(
  token: string | undefined,
  name: string,
  args: Record<string, unknown> = {},
  id = 1,
): Promise<Response> {
  return mcpRequest(token, "tools/call", { name, arguments: args }, id);
}

export function structuredContent(responseBody: unknown): Record<string, unknown> | undefined {
  if (!isRecord(responseBody) || !isRecord(responseBody.result)) return undefined;
  return isRecord(responseBody.result.structuredContent) ? responseBody.result.structuredContent : undefined;
}

export function contentText(responseBody: unknown): string {
  if (!isRecord(responseBody) || !isRecord(responseBody.result) || !Array.isArray(responseBody.result.content)) {
    return "";
  }
  return responseBody.result.content
    .filter((block): block is Record<string, unknown> => isRecord(block) && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n");
}

export async function responseBody(response: Response): Promise<unknown> {
  return response.json();
}
