import { makeSignature } from "better-auth/crypto";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { auth, MCP_RESOURCE, ORGANIZATION_SELECTION_PAGE } from "../src/auth";
import { createTestUser } from "./helpers";

const allowedScopes = ["openid", "offline_access"];
const callbackUri = "https://client-callback.example.test/oauth/callback?x=%3Cscript%3E";

type DcrClient = { client_id: string };
type FormPostRoute = { path: string; headers: Record<string, string>; body: string };

async function workerRequest(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(new Request(new URL(path, MCP_RESOURCE), init));
}

async function postForm(
  path: string,
  headers: Record<string, string>,
  body = "",
): Promise<Response> {
  return workerRequest(path, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body,
  });
}

async function registerDcrClient(options: { name?: string; redirectUri?: string; scope?: string } = {}): Promise<string> {
  const body: Record<string, unknown> = {
    client_name: options.name ?? `OAuth test ${crypto.randomUUID()}`,
    redirect_uris: [options.redirectUri ?? callbackUri],
    token_endpoint_auth_method: "none",
    application_type: "web",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  };
  if (options.scope !== undefined) body.scope = options.scope;

  const response = await workerRequest("/api/auth/oauth2/register", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: new URL(MCP_RESOURCE).origin,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`DCR registration failed (${response.status}): ${await response.text()}`);
  }
  const registered: unknown = await response.json();
  if (typeof registered !== "object" || registered === null || !("client_id" in registered) ||
      typeof registered.client_id !== "string") {
    throw new Error("DCR registration did not return a client_id.");
  }
  return (registered as DcrClient).client_id;
}

async function pkceChallenge(): Promise<string> {
  const verifier = `${crypto.randomUUID()}-${crypto.randomUUID()}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function signedOAuthQuery(
  overrides: Record<string, string> = {},
  options: { expiresAt?: number; omit?: string[] } = {},
): Promise<string> {
  const params = new URLSearchParams({
    client_id: "test-client",
    redirect_uri: callbackUri,
    response_type: "code",
    code_challenge: await pkceChallenge(),
    code_challenge_method: "S256",
    resource: MCP_RESOURCE,
    scope: allowedScopes.join(" "),
    state: crypto.randomUUID(),
    exp: String(options.expiresAt ?? Math.floor(Date.now() / 1000) + 600),
    ...overrides,
  });
  for (const name of options.omit ?? []) params.delete(name);

  // Match Better Auth 1.7.29's signed-query canonicalization for test requests.
  const canonical = new URLSearchParams(
    [...params.entries()].sort(([keyA, valueA], [keyB, valueB]) =>
      keyA < keyB ? -1 : keyA > keyB ? 1 : valueA < valueB ? -1 : valueA > valueB ? 1 : 0,
    ),
  ).toString();
  const { secret } = await auth.$context;
  params.set("sig", await makeSignature(canonical, secret));
  return params.toString();
}

async function currentActiveOrganization(sessionCookie: string): Promise<string | null | undefined> {
  const session = await auth.api.getSession({ headers: new Headers({ cookie: sessionCookie }) });
  return session?.session.activeOrganizationId;
}

async function selectOrganization(
  sessionCookie: string,
  organizationId: string,
  oauthQuery: string,
): Promise<Response> {
  const form = new URLSearchParams({ organizationId, oauth_query: oauthQuery });
  return workerRequest(ORGANIZATION_SELECTION_PAGE, {
    method: "POST",
    headers: {
      cookie: sessionCookie,
      origin: new URL(MCP_RESOURCE).origin,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });
}

async function createSecondOrganization(sessionCookie: string): Promise<string> {
  const created = await auth.api.createOrganization({
    headers: new Headers({ cookie: sessionCookie }),
    body: {
      name: `OAuth selection ${crypto.randomUUID()}`,
      slug: `oauth-selection-${crypto.randomUUID()}`,
      keepCurrentActiveOrganization: true,
    },
  });
  return created.id;
}

describe("Step 04 OAuth hardening", () => {
  it("advertises only the configured scopes and applies them as DCR defaults", async () => {
    const metadataResponse = await workerRequest("/api/auth/.well-known/oauth-authorization-server");
    expect(metadataResponse.status).toBe(200);
    const metadata: unknown = await metadataResponse.json();
    expect(typeof metadata).toBe("object");
    expect(metadata).not.toBeNull();
    if (typeof metadata !== "object" || metadata === null || !("scopes_supported" in metadata)) {
      throw new Error("OAuth metadata did not include scopes_supported.");
    }
    expect(metadata.scopes_supported).toEqual(allowedScopes);
    // CIMD is intentionally disabled in Step 12 (ChatGPT CIMD 403), so the
    // metadata must not advertise client ID metadata document support.
    expect(metadata).not.toHaveProperty("client_id_metadata_document_supported");

    const clientId = await registerDcrClient();
    const client = await env.DB.prepare("SELECT scopes FROM oauthClient WHERE clientId = ? LIMIT 1")
      .bind(clientId)
      .first<{ scopes: string | null }>();
    expect(client).not.toBeNull();
    if (!client) throw new Error("Registered DCR client was not persisted.");
    const registeredScopes = client.scopes?.startsWith("[")
      ? JSON.parse(client.scopes) as string[]
      : (client.scopes ?? "").split(/\s+/).filter(Boolean);
    expect(registeredScopes).toEqual(allowedScopes);
  });

  it("rejects unauthorized scopes during client registration and authorization", async () => {
    const rejectedRegistration = await workerRequest("/api/auth/oauth2/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        origin: new URL(MCP_RESOURCE).origin,
      },
      body: JSON.stringify({
        client_name: "Scope escalation attempt",
        redirect_uris: [callbackUri],
        token_endpoint_auth_method: "none",
        application_type: "web",
        grant_types: ["authorization_code"],
        response_types: ["code"],
        scope: "openid profile",
      }),
    });
    expect(rejectedRegistration.status).not.toBe(201);
    expect(rejectedRegistration.headers.get("location")).toBeNull();

    const user = await createTestUser();
    const clientId = await registerDcrClient();
    const authorizeUrl = new URL("/api/auth/oauth2/authorize", MCP_RESOURCE);
    authorizeUrl.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUri,
      response_type: "code",
      code_challenge: await pkceChallenge(),
      code_challenge_method: "S256",
      resource: MCP_RESOURCE,
      scope: "openid profile",
      state: crypto.randomUUID(),
    }).toString();
    const authorizationResponse = await exports.default.fetch(new Request(authorizeUrl, {
      headers: { cookie: user.sessionCookie },
      redirect: "manual",
    }));
    expect([302, 400]).toContain(authorizationResponse.status);
    if (authorizationResponse.status === 302) {
      const errorUrl = new URL(authorizationResponse.headers.get("location") ?? "/", MCP_RESOURCE);
      expect(errorUrl.searchParams.get("error")).toBeTruthy();
      expect(errorUrl.searchParams.has("code")).toBe(false);
    }

    const tokenCount = await env.DB.prepare("SELECT COUNT(*) AS count FROM oauthAccessToken WHERE clientId = ?")
      .bind(clientId)
      .first<{ count: number }>();
    expect(tokenCount?.count).toBe(0);
  });

  it("labels anonymous DCR clients and safely displays their name and callback host", async () => {
    const user = await createTestUser();
    const maliciousName = `<img src=x onerror=alert(1)> & "untrusted"`;
    const clientId = await registerDcrClient({ name: maliciousName });
    const storedClient = await env.DB.prepare("SELECT userId, referenceId FROM oauthClient WHERE clientId = ?")
      .bind(clientId)
      .first<{ userId: string | null; referenceId: string | null }>();
    expect(storedClient).toEqual({ userId: null, referenceId: null });

    const oauthQuery = await signedOAuthQuery({ client_id: clientId });
    const consentUrl = new URL("/consent", MCP_RESOURCE);
    consentUrl.searchParams.set("oauth_query", oauthQuery);
    const response = await exports.default.fetch(new Request(consentUrl, {
      headers: { cookie: user.sessionCookie },
    }));

    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Unverified application");
    expect(html).toContain("Application name (supplied by the client, not verified)");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; &amp; &quot;untrusted&quot;");
    expect(html).not.toContain(maliciousName);
    expect(html).toContain("client-callback.example.test");
    expect(html).not.toContain("/oauth/callback");
    expect(html).not.toContain("%3Cscript%3E");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    const scriptNonce = html.match(/<script nonce="([^"]+)">/)?.[1];
    expect(scriptNonce).toBeTruthy();
    expect(response.headers.get("content-security-policy")).toContain(`script-src 'nonce-${scriptNonce}'`);
    expect(response.headers.get("content-security-policy")).toContain("connect-src 'self'");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("does not change the active organization for invalid, tampered, expired, incomplete, or out-of-policy queries", async () => {
    const user = await createTestUser();
    const secondOrganizationId = await createSecondOrganization(user.sessionCookie);
    expect(await currentActiveOrganization(user.sessionCookie)).toBe(user.organizationId);

    const valid = await signedOAuthQuery();
    const tamperedParams = new URLSearchParams(valid);
    tamperedParams.set("resource", "https://attacker.example/mcp");
    const incomplete = await signedOAuthQuery({}, { omit: ["resource"] });
    const expired = await signedOAuthQuery({}, { expiresAt: Math.floor(Date.now() / 1000) - 1 });
    const outOfPolicyScope = await signedOAuthQuery({ scope: "openid profile" });
    const cases = [
      { label: "invalid", query: "not-a-signed-oauth-query" },
      { label: "tampered", query: tamperedParams.toString() },
      { label: "expired", query: expired },
      { label: "incomplete", query: incomplete },
      { label: "unauthorized scope", query: outOfPolicyScope },
    ];

    for (const testCase of cases) {
      const response = await selectOrganization(user.sessionCookie, secondOrganizationId, testCase.query);
      expect(response.status, `${testCase.label} OAuth query`).toBe(400);
      expect(await currentActiveOrganization(user.sessionCookie), `${testCase.label} OAuth query`).toBe(user.organizationId);
    }
  });

  it("uses the same strict Origin policy for all OAuth form POST routes", async () => {
    const user = await createTestUser();
    const routes: FormPostRoute[] = [
      {
        path: "/sign-in",
        headers: {},
        body: new URLSearchParams({ email: "person@example.test" }).toString(),
      },
      {
        path: "/consent",
        headers: { cookie: user.sessionCookie },
        body: "",
      },
      {
        path: ORGANIZATION_SELECTION_PAGE,
        headers: {},
        body: "",
      },
    ];
    const invalidOrigins: Array<{ label: string; headers: Record<string, string> }> = [
      { label: "missing", headers: {} },
      { label: "malformed", headers: { origin: "not a URL" } },
      { label: "mismatching", headers: { origin: "https://attacker.example" } },
    ];

    for (const route of routes) {
      for (const invalidOrigin of invalidOrigins) {
        const response = await postForm(route.path, {
          ...route.headers,
          ...invalidOrigin.headers,
        }, route.body);
        expect(response.status, `${route.path}: ${invalidOrigin.label} Origin`).toBe(403);
      }

      const matchingOrigin = await postForm(route.path, {
        ...route.headers,
        origin: new URL(MCP_RESOURCE).origin,
      }, route.body);
      expect(matchingOrigin.status, `${route.path}: matching Origin`).toBe(400);
    }
  });

  it("allows a null Origin only with same-origin Fetch Metadata on all OAuth form POST routes", async () => {
    const user = await createTestUser();
    const routes: FormPostRoute[] = [
      {
        path: "/sign-in",
        headers: {},
        body: new URLSearchParams({ email: "person@example.test" }).toString(),
      },
      {
        path: "/consent",
        headers: { cookie: user.sessionCookie },
        body: "",
      },
      {
        path: ORGANIZATION_SELECTION_PAGE,
        headers: {},
        body: "",
      },
    ];
    const rejectedFetchMetadata: Array<{ label: string; headers: Record<string, string> }> = [
      { label: "missing", headers: {} },
      { label: "same-site", headers: { "sec-fetch-site": "same-site" } },
      { label: "cross-site", headers: { "sec-fetch-site": "cross-site" } },
    ];

    for (const route of routes) {
      const sameOrigin = await postForm(route.path, {
        ...route.headers,
        origin: "null",
        "sec-fetch-site": "same-origin",
      }, route.body);
      expect(sameOrigin.status, `${route.path}: null Origin from same-origin context`).toBe(400);

      for (const fetchMetadata of rejectedFetchMetadata) {
        const response = await postForm(route.path, {
          ...route.headers,
          origin: "null",
          ...fetchMetadata.headers,
        }, route.body);
        expect(response.status, `${route.path}: null Origin with ${fetchMetadata.label} Fetch Metadata`).toBe(403);
      }
    }
  });

  it("logs only sanitized consent stages, never submitted OAuth values", async () => {
    const user = await createTestUser();
    const sensitiveSentinel = "private-oauth-query-sentinel";
    const sensitiveStateSentinel = "private-state-sentinel";
    const clientId = await registerDcrClient();
    const validOAuthQuery = await signedOAuthQuery({
      client_id: clientId,
      state: sensitiveStateSentinel,
    });
    const expiredOAuthQuery = await signedOAuthQuery({
      client_id: clientId,
    }, { expiresAt: Math.floor(Date.now() / 1000) - 1 });
    const duplicateSignatureParams = new URLSearchParams(validOAuthQuery);
    duplicateSignatureParams.append("sig", "duplicate-signature-sentinel");
    const duplicateSignatureQuery = duplicateSignatureParams.toString();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    try {
      const failedResponse = await postForm("/consent", {
        cookie: user.sessionCookie,
        origin: new URL(MCP_RESOURCE).origin,
      }, new URLSearchParams({
        decision: "accept",
        oauth_query: sensitiveSentinel,
      }).toString());

      expect(failedResponse.status).toBe(400);
      expect(info.mock.calls[0][0]).toMatchObject({
        stage: "consent_validation_failed",
        httpStatus: 400,
        errorCategory: "invalid_signature",
      });

      const expiredResponse = await postForm("/consent", {
        cookie: user.sessionCookie,
        origin: new URL(MCP_RESOURCE).origin,
      }, new URLSearchParams({
        decision: "accept",
        oauth_query: expiredOAuthQuery,
      }).toString());

      expect(expiredResponse.status).toBe(400);
      expect(info.mock.calls[1][0]).toMatchObject({
        stage: "consent_validation_failed",
        httpStatus: 400,
        errorCategory: "invalid_signature",
      });

      const duplicateSignatureResponse = await postForm("/consent", {
        cookie: user.sessionCookie,
        origin: new URL(MCP_RESOURCE).origin,
      }, new URLSearchParams({
        decision: "accept",
        oauth_query: duplicateSignatureQuery,
      }).toString());

      expect(duplicateSignatureResponse.status).toBe(400);
      expect(info.mock.calls[2][0]).toMatchObject({
        stage: "consent_validation_failed",
        httpStatus: 400,
        errorCategory: "invalid_signature",
      });

      const successStart = info.mock.calls.length;
      const successfulResponse = await postForm("/consent", {
        cookie: user.sessionCookie,
        origin: new URL(MCP_RESOURCE).origin,
      }, new URLSearchParams({
        decision: "accept",
        oauth_query: validOAuthQuery,
      }).toString());

      expect(successfulResponse.status).toBe(200);
      const successfulDiagnostics = info.mock.calls
        .slice(successStart)
        .map(([diagnostic]) => diagnostic as Record<string, unknown>);
      expect(successfulDiagnostics.map(({ stage }) => stage)).toEqual([
        "consent_validation_passed",
        "better_auth_consent_handler_entered",
        "better_auth_consent_handler_returned",
        "consent_response_returned",
      ]);
      const successfulCorrelationId = successfulDiagnostics[0].correlationId;
      expect(successfulDiagnostics.every(({ correlationId }) => correlationId === successfulCorrelationId)).toBe(true);

      for (const [diagnostic] of info.mock.calls) {
        expect(Object.keys(diagnostic).sort()).toEqual([
          "correlationId",
          "errorCategory",
          "httpStatus",
          "stage",
        ]);
        expect(diagnostic).toMatchObject({
          correlationId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
        });
      }
      expect(JSON.stringify(info.mock.calls)).not.toContain(sensitiveSentinel);
      expect(JSON.stringify(info.mock.calls)).not.toContain(sensitiveStateSentinel);
      expect(JSON.stringify(info.mock.calls)).not.toContain(validOAuthQuery);
      expect(JSON.stringify(info.mock.calls)).not.toContain(expiredOAuthQuery);
      expect(JSON.stringify(info.mock.calls)).not.toContain(duplicateSignatureQuery);
    } finally {
      info.mockRestore();
      await env.DB.prepare("DELETE FROM oauthClient WHERE clientId = ?").bind(clientId).run();
    }
  });

  it("logs token endpoint status and exceptions without request or error contents", async () => {
    const sensitiveSentinel = "private-token-request-sentinel";
    const syntheticTestError = "synthetic OAuth handler failure";
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const originalAuthHandler = auth.handler.bind(auth);
    const handlerSpy = vi.spyOn(auth, "handler").mockImplementation(async (request) => {
      if (new URL(request.url).pathname === "/api/auth/oauth2/token") {
        return Response.json({ error: sensitiveSentinel }, { status: 400 });
      }
      return originalAuthHandler(request);
    });

    try {
      const response = await workerRequest(`/api/auth/oauth2/token?code=${sensitiveSentinel}`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: `code_verifier=${sensitiveSentinel}`,
      });
      expect(response.status).toBe(400);
      const returnedDiagnostics = info.mock.calls.map(([entry]) => entry as Record<string, unknown>);
      expect(returnedDiagnostics).toMatchObject([
        { stage: "token_endpoint_entered", httpStatus: null, errorCategory: null },
        { stage: "token_endpoint_returned", httpStatus: 400, errorCategory: "token_endpoint_non_success" },
      ]);
      for (const diagnostic of returnedDiagnostics) {
        expect(Object.keys(diagnostic).sort()).toEqual([
          "correlationId",
          "errorCategory",
          "httpStatus",
          "stage",
        ]);
      }
      expect(returnedDiagnostics[0].correlationId).toBe(returnedDiagnostics[1].correlationId);

      handlerSpy.mockImplementation(async (request) => {
        if (new URL(request.url).pathname === "/api/auth/oauth2/token") {
          throw new Error(syntheticTestError);
        }
        return originalAuthHandler(request);
      });
      await expect(workerRequest(`/api/auth/oauth2/token?code=${sensitiveSentinel}`, {
        method: "POST",
        body: `code=${sensitiveSentinel}`,
      })).rejects.toThrow(syntheticTestError);
      const failedDiagnostics = info.mock.calls
        .slice(2)
        .map(([entry]) => entry as Record<string, unknown>);
      expect(failedDiagnostics).toMatchObject([
        { stage: "token_endpoint_entered", httpStatus: null, errorCategory: null },
        { stage: "token_endpoint_failed", httpStatus: 500, errorCategory: "token_endpoint_exception" },
      ]);
      expect(failedDiagnostics[0].correlationId).toBe(failedDiagnostics[1].correlationId);
      for (const diagnostic of failedDiagnostics) {
        expect(Object.keys(diagnostic).sort()).toEqual([
          "correlationId",
          "errorCategory",
          "httpStatus",
          "stage",
        ]);
      }
      expect(JSON.stringify(info.mock.calls)).not.toContain(sensitiveSentinel);
      expect(JSON.stringify(info.mock.calls)).not.toContain(syntheticTestError);
    } finally {
      handlerSpy.mockRestore();
      info.mockRestore();
    }
  });

  it("continues a valid code, S256 PKCE, canonical-resource flow after selecting a member organization", async () => {
    const user = await createTestUser();
    const secondOrganizationId = await createSecondOrganization(user.sessionCookie);
    const clientId = await registerDcrClient();
    const authorizeUrl = new URL("/api/auth/oauth2/authorize", MCP_RESOURCE);
    authorizeUrl.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUri,
      response_type: "code",
      code_challenge: await pkceChallenge(),
      code_challenge_method: "S256",
      resource: MCP_RESOURCE,
      scope: allowedScopes.join(" "),
      state: crypto.randomUUID(),
    }).toString();
    const authorizationResponse = await exports.default.fetch(new Request(authorizeUrl, {
      headers: { cookie: user.sessionCookie, accept: "text/html" },
      redirect: "manual",
    }));
    expect([302, 303]).toContain(authorizationResponse.status);
    const authorizationLocation = authorizationResponse.headers.get("location");
    expect(authorizationLocation, `Authorize response ${authorizationResponse.status}: ${JSON.stringify(Object.fromEntries(authorizationResponse.headers))} ${await authorizationResponse.clone().text()}`).not.toBeNull();
    const authorizationUrl = new URL(authorizationLocation as string, MCP_RESOURCE);
    const oauthQuery = authorizationUrl.searchParams.get("oauth_query") ?? authorizationUrl.search.slice(1);
    expect(oauthQuery).not.toBeNull();

    const oauthSetCookies = authorizationResponse.headers.getSetCookie();
    const continuationCookie = [user.sessionCookie, ...oauthSetCookies.map((cookie) => cookie.split(";", 1)[0])].join("; ");
    const response = await selectOrganization(continuationCookie, secondOrganizationId, oauthQuery as string);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Authorize access");
    expect(await currentActiveOrganization(user.sessionCookie)).toBe(secondOrganizationId);
  });
});
