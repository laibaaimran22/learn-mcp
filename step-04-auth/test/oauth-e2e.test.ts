import { env, exports } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { describe, expect, it, vi } from "vitest";
import { auth, MCP_RESOURCE, ORGANIZATION_SELECTION_PAGE } from "../src/auth";
import {
  contentText,
  createTestUser,
  mcpRequest,
  responseBody,
  structuredContent,
  toolCall,
  type TestUser,
} from "./helpers";

const callbackOrigin = "https://oauth-e2e-callback.example.test";
const scopes = "openid offline_access";

type OAuthTestState = {
  users: TestUser[];
  organizations: string[];
  clients: string[];
  authorizationCodes: string[];
  noteKeys: string[];
};

type PkcePair = { verifier: string; challenge: string };
type IssuedToken = { accessToken: string; organizationId: string; user: TestUser };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function workerRequest(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(new Request(new URL(path, MCP_RESOURCE), { ...init, redirect: init?.redirect ?? "manual" }));
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function updateCookies(cookieHeader: string, setCookies: string[]): string {
  const jar = new Map<string, string>();
  for (const pair of cookieHeader.split(";")) {
    const separator = pair.indexOf("=");
    if (separator > 0) jar.set(pair.slice(0, separator).trim(), pair.trim());
  }
  for (const cookie of setCookies) {
    const pair = cookie.split(";", 1)[0];
    const separator = pair.indexOf("=");
    if (separator > 0) jar.set(pair.slice(0, separator).trim(), pair);
  }
  return [...jar.values()].join("; ");
}

function consentOAuthQueryFromHtml(html: string): string {
  const hiddenInput = html.match(/<input\b[^>]*\bname="oauth_query"[^>]*>/)?.[0];
  const escapedValue = hiddenInput?.match(/\bvalue="([^"]*)"/)?.[1];
  if (escapedValue === undefined) {
    throw new Error("Consent page did not include its hidden OAuth query field.");
  }

  const entities: Record<string, string> = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#39;": "'",
  };
  return escapedValue.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => entities[entity] ?? entity);
}

async function createPkcePair(): Promise<PkcePair> {
  const verifier = `${crypto.randomUUID()}-${crypto.randomUUID()}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

async function registerClient(state: OAuthTestState): Promise<{ clientId: string; redirectUri: string }> {
  const redirectUri = `${callbackOrigin}/${crypto.randomUUID()}`;
  const response = await workerRequest("/api/auth/oauth2/register", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: new URL(MCP_RESOURCE).origin,
    },
    body: JSON.stringify({
      client_name: `Local OAuth E2E ${crypto.randomUUID()}`,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      application_type: "web",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(response.status).toBe(201);
  const body: unknown = await response.json();
  if (!isRecord(body) || typeof body.client_id !== "string") {
    throw new Error("Local DCR did not return a client ID.");
  }
  state.clients.push(body.client_id);
  return { clientId: body.client_id, redirectUri };
}

async function authorizeAndConsent(
  state: OAuthTestState,
  user: TestUser,
  organizationId: string,
  clientId: string,
  redirectUri: string,
  pkce: PkcePair,
): Promise<{ code: string; stateValue: string }> {
  const stateValue = crypto.randomUUID();
  const authorizeUrl = new URL("/api/auth/oauth2/authorize", MCP_RESOURCE);
  authorizeUrl.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
    resource: MCP_RESOURCE,
    scope: scopes,
    state: stateValue,
  }).toString();

  const authorization = await exports.default.fetch(new Request(authorizeUrl, {
    headers: { cookie: user.sessionCookie, accept: "text/html" },
    redirect: "manual",
  }));
  expect([302, 303]).toContain(authorization.status);
  const location = authorization.headers.get("location");
  expect(location).not.toBeNull();
  const continuation = new URL(location as string, MCP_RESOURCE);
  const oauthQuery = continuation.searchParams.get("oauth_query") ?? continuation.search.slice(1);
  expect(oauthQuery.length).toBeGreaterThan(0);
  let cookies = updateCookies(user.sessionCookie, authorization.headers.getSetCookie());

  const selection = await workerRequest(ORGANIZATION_SELECTION_PAGE, {
    method: "POST",
    headers: {
      cookie: cookies,
      origin: new URL(MCP_RESOURCE).origin,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ organizationId, oauth_query: oauthQuery }).toString(),
  });
  const diagnostic = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    let continuationResponse = selection;
    cookies = updateCookies(cookies, continuationResponse.headers.getSetCookie());
    let consentPage: Response | undefined;
    for (let redirects = 0; redirects < 6; redirects += 1) {
      if (!continuationResponse.headers.has("location")) break;
      const nextUrl = new URL(continuationResponse.headers.get("location") as string, MCP_RESOURCE);
      const nextPath = `${nextUrl.pathname}${nextUrl.search}`;
      continuationResponse = await workerRequest(nextPath, { headers: { cookie: cookies } });
      cookies = updateCookies(cookies, continuationResponse.headers.getSetCookie());
      if (nextUrl.pathname === "/consent" && continuationResponse.status === 200) {
        consentPage = continuationResponse;
        break;
      }
    }
    expect(consentPage?.status).toBe(200);
    if (!consentPage) throw new Error("OAuth continuation did not reach the local consent page.");
    const consentHtml = await consentPage.text();
    expect(consentHtml).toContain("Authorize access");
    const submittedOAuthQuery = consentOAuthQueryFromHtml(consentHtml);
    const encodedConsentForm = new URLSearchParams({
      decision: "accept",
      oauth_query: submittedOAuthQuery,
    }).toString();
    const parsedConsentForm = new URLSearchParams(encodedConsentForm);
    expect(parsedConsentForm.get("oauth_query")).toBe(submittedOAuthQuery);
    expect((await auth.api.getSession({ headers: new Headers({ cookie: user.sessionCookie }) }))?.session.activeOrganizationId)
      .toBe(organizationId);

    const consentRefreshCookie = "oauth-consent-refresh=test-value; Path=/; HttpOnly; Secure; SameSite=None";
    const originalAuthHandler = auth.handler.bind(auth);
    const handlerSpy = vi.spyOn(auth, "handler").mockImplementation(async (authRequest) => {
      const response = await originalAuthHandler(authRequest);
      if (new URL(authRequest.url).pathname !== "/api/auth/oauth2/consent") return response;

      const headers = new Headers(response.headers);
      headers.append("set-cookie", consentRefreshCookie);
      return new Response(response.clone().body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    });
    let consent: Response;
    try {
      consent = await workerRequest("/consent", {
        method: "POST",
        headers: {
          cookie: cookies,
          origin: new URL(MCP_RESOURCE).origin,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: encodedConsentForm,
      });
    } finally {
      handlerSpy.mockRestore();
    }
    expect(consent.headers.getSetCookie()).toContain(consentRefreshCookie);
    const expectedVersionId = typeof env.VERSION_METADATA?.id === "string"
      ? env.VERSION_METADATA.id
      : null;
    expect(diagnostic).toHaveBeenCalledTimes(2);
    expect(diagnostic.mock.calls.map(([entry]) => entry)).toEqual([
      {
        method: "GET",
        signatureVerificationPassed: true,
        queryExpired: false,
        exactlyOneSignatureParameter: true,
        workerVersionId: expectedVersionId,
      },
      {
        method: "POST",
        signatureVerificationPassed: true,
        queryExpired: false,
        exactlyOneSignatureParameter: true,
        workerVersionId: expectedVersionId,
      },
    ]);
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain(submittedOAuthQuery);
    expect(
      consent.status,
      `Consent response content-type=${consent.headers.get("content-type") ?? "none"}; redirect=${consent.headers.has("location")}`,
    ).toBe(303);
    const callback = consent.headers.get("location");
    expect(callback).not.toBeNull();
    const callbackUrl = new URL(callback as string);
    expect(callbackUrl.origin + callbackUrl.pathname).toBe(redirectUri);
    expect(callbackUrl.searchParams.get("state")).toBe(stateValue);
    const code = callbackUrl.searchParams.get("code");
    expect(code).toBeTruthy();
    state.authorizationCodes.push(code as string);
    return { code: code as string, stateValue };
  } finally {
    diagnostic.mockRestore();
  }
}

async function exchangeCode(
  clientId: string,
  redirectUri: string,
  code: string,
  verifier: string,
): Promise<Response> {
  return workerRequest("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource: MCP_RESOURCE,
    }).toString(),
  });
}

async function issueToken(
  state: OAuthTestState,
  user: TestUser,
  organizationId: string,
): Promise<IssuedToken> {
  const client = await registerClient(state);
  const pkce = await createPkcePair();
  const { code } = await authorizeAndConsent(
    state,
    user,
    organizationId,
    client.clientId,
    client.redirectUri,
    pkce,
  );
  const tokenResponse = await exchangeCode(client.clientId, client.redirectUri, code, pkce.verifier);
  expect(tokenResponse.status).toBe(200);
  const tokenBody: unknown = await tokenResponse.json();
  if (!isRecord(tokenBody) || typeof tokenBody.access_token !== "string") {
    throw new Error("OAuth token endpoint did not return an access token.");
  }
  return { accessToken: tokenBody.access_token, organizationId, user };
}

async function cleanup(state: OAuthTestState): Promise<void> {
  for (const key of state.noteKeys) await env.NOTES.delete(key);
  for (const code of state.authorizationCodes) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
    await env.DB.prepare("DELETE FROM verification WHERE identifier = ?")
      .bind(base64Url(new Uint8Array(digest)))
      .run();
  }
  for (const clientId of state.clients) {
    await env.DB.prepare("DELETE FROM oauthClient WHERE clientId = ?").bind(clientId).run();
  }
  for (const user of state.users) {
    await env.DB.prepare('DELETE FROM "user" WHERE id = ?').bind(user.id).run();
  }
  for (const organizationId of state.organizations) {
    await env.DB.prepare("DELETE FROM organization WHERE id = ?").bind(organizationId).run();
  }
}

async function createTrackedUser(state: OAuthTestState): Promise<TestUser> {
  const user = await createTestUser();
  state.users.push(user);
  state.organizations.push(user.organizationId);
  return user;
}

function noteIdFrom(response: Response): Promise<string> {
  return responseBody(response).then((body) => {
    const note = structuredContent(body)?.note;
    if (!isRecord(note) || typeof note.id !== "string") {
      throw new Error("The created local test note did not include an ID.");
    }
    return note.id;
  });
}

describe("Step 04 local OAuth end-to-end", () => {
  it("consents, issues a code, enforces S256 PKCE, verifies claims, and authenticates MCP", async () => {
    const state: OAuthTestState = {
      users: [],
      organizations: [],
      clients: [],
      authorizationCodes: [],
      noteKeys: [],
    };
    try {
      const user = await createTrackedUser(state);
      const personalMembership = await env.DB.prepare(
        "SELECT role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1",
      )
        .bind(user.id, user.organizationId)
        .first<{ role: string }>();
      expect(personalMembership?.role).toBe("admin");
      const client = await registerClient(state);
      const pkce = await createPkcePair();
      const { code } = await authorizeAndConsent(
        state,
        user,
        user.organizationId,
        client.clientId,
        client.redirectUri,
        pkce,
      );

      const incorrectVerifier = `${pkce.verifier}-incorrect`;
      const rejected = await exchangeCode(client.clientId, client.redirectUri, code, incorrectVerifier);
      expect(rejected.status).toBe(400);

      const tokenResponse = await exchangeCode(client.clientId, client.redirectUri, code, pkce.verifier);
      expect(tokenResponse.status).toBe(200);
      const tokenBody: unknown = await tokenResponse.json();
      if (!isRecord(tokenBody) || typeof tokenBody.access_token !== "string") {
        throw new Error("OAuth token endpoint did not return an access token.");
      }

      const verifiedResponse = await requireMcpAuth(
        auth,
        (_request, claims) => Response.json({ sub: claims.sub, organizationId: claims.organizationId }),
        { resource: MCP_RESOURCE },
      )(new Request(MCP_RESOURCE, {
        headers: { authorization: `Bearer ${tokenBody.access_token}` },
      }));
      expect(verifiedResponse.status).toBe(200);
      const verifiedClaims: unknown = await verifiedResponse.json();
      expect(isRecord(verifiedClaims)).toBe(true);
      if (!isRecord(verifiedClaims)) throw new Error("The MCP token verifier returned no claims.");
      expect(verifiedClaims.sub).toBe(user.id);
      expect(verifiedClaims.organizationId).toBe(user.organizationId);

      const tools = await mcpRequest(tokenBody.access_token, "tools/list", {});
      expect(tools.status).toBe(200);
      const toolsBody: unknown = await responseBody(tools);
      const result = isRecord(toolsBody) && isRecord(toolsBody.result) ? toolsBody.result : undefined;
      expect(result?.tools).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "list_notes" }),
        expect.objectContaining({ name: "list_company_members" }),
      ]));
    } finally {
      await cleanup(state);
    }
  });

  it("enforces tenant isolation and current admin/member roles with OAuth-issued tokens", async () => {
    const state: OAuthTestState = {
      users: [],
      organizations: [],
      clients: [],
      authorizationCodes: [],
      noteKeys: [],
    };
    try {
      const admin = await createTrackedUser(state);
      const otherUser = await createTrackedUser(state);
      const adminToken = await issueToken(state, admin, admin.organizationId);
      const otherToken = await issueToken(state, otherUser, otherUser.organizationId);

      const created = await toolCall(adminToken.accessToken, "create_note", {
        title: `OAuth tenant test ${crypto.randomUUID()}`,
        body: "This local note is scoped to one OAuth user and organization.",
      });
      expect(created.status).toBe(200);
      const noteId = await noteIdFrom(created);
      const noteKey = `org:${admin.organizationId}:user:${admin.id}:note:${noteId}`;
      state.noteKeys.push(noteKey);

      const otherRead = await toolCall(otherToken.accessToken, "get_note", { id: noteId });
      expect(contentText(await responseBody(otherRead))).toContain(`No note with id "${noteId}"`);

      const membership = await auth.api.addMember({
        headers: new Headers({ cookie: admin.sessionCookie }),
        body: { organizationId: admin.organizationId, userId: otherUser.id, role: "member" },
      });
      expect(membership.organizationId).toBe(admin.organizationId);

      const memberToken = await issueToken(state, otherUser, admin.organizationId);
      const adminListing = await toolCall(adminToken.accessToken, "list_company_members");
      expect(adminListing.status).toBe(200);
      expect(await adminListing.text()).toContain(otherUser.email);

      const memberListing = await toolCall(memberToken.accessToken, "list_company_members");
      expect(memberListing.status).toBe(200);
      expect(await memberListing.text()).toContain("403 Forbidden");

      await env.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?")
        .bind(admin.organizationId, admin.id)
        .run();
      const demotedAdminListing = await toolCall(adminToken.accessToken, "list_company_members");
      expect(await demotedAdminListing.text()).toContain("403 Forbidden");
    } finally {
      await cleanup(state);
    }
  });
});
