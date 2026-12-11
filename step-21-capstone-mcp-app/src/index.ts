import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { auth, MCP_RESOURCE, ORGANIZATION_SELECTION_PAGE } from "./auth";
import { registerBusinessTools } from "./business-tools";
import { createSkillsExtension } from "./skills";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { WIDGET_HTML, WIDGET_URIS } from "./widgets";
import { normalizeTenantTier, type TenantTier } from "./tenant";
import { forTenant } from "./tenant";
import { applyWebhookEvent, verifyWebhookSignature } from "./billing";
import type { TenantDatabase } from "./tenant";
import { createDatabase } from "./database";
import { SELECT_REPORT_SQL, LIST_REPORTS_SQL, UPDATE_REPORT_STATUS_SQL } from "./sql";
import { withAudit } from "./audit";

// Exported for the `USER_STATE` Durable Object binding in wrangler.jsonc.
export { UserState } from "./user-state";
export { UsageCounter } from "./usage";
export { GenerateInventoryReport } from "./workflow";
type AuthorizationContext = {
  userId: string;
  organizationId: string;
  role: string;
  // Resolved from the company record on every request, never from the token
  // body or a tool argument, so a client cannot choose its own database.
  tier: TenantTier;
};

type MembershipRow = {
  organizationId: string;
  role: string;
  tier: string | null;
};

type OrganizationChoice = { id: string; name: string };

type CompanyMemberRow = {
  name: string;
  email: string;
  role: string;
  joinedAt: string;
};

type OAuthDiagnosticStage =
  | "consent_validation_passed"
  | "consent_validation_failed"
  | "better_auth_consent_handler_entered"
  | "better_auth_consent_handler_returned"
  | "better_auth_consent_handler_failed"
  | "consent_response_returned"
  | "token_endpoint_entered"
  | "token_endpoint_returned"
  | "token_endpoint_failed";

type OAuthErrorCategory =
  | "session_missing"
  | "session_lookup_exception"
  | "origin_rejected"
  | "invalid_form"
  | "form_parse_exception"
  | "invalid_signature"
  | "signature_verification_exception"
  | "handler_non_success"
  | "handler_exception"
  | "invalid_handler_response"
  | "invalid_continuation"
  | "token_endpoint_non_success"
  | "token_endpoint_exception";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function resolveAuthorizationContext(
  userId: string,
  organizationId: string,
): Promise<AuthorizationContext | null> {
  const membership = await env.DB.prepare(
    `SELECT member.organizationId AS organizationId,
            member.role AS role,
            organization.tier AS tier
     FROM member
     INNER JOIN organization ON organization.id = member.organizationId
     WHERE member.userId = ?
       AND member.organizationId = ?
     LIMIT 1`,
  )
    .bind(userId, organizationId)
    .first<MembershipRow>();

  if (!membership) return null;
  return {
    userId,
    organizationId: membership.organizationId,
    role: membership.role,
    tier: normalizeTenantTier(membership.tier),
  };
}

function forbiddenResponse() {
  return Response.json({ error: "A current organization membership is required." }, { status: 403 });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}

function htmlResponse(
  content: string,
  status = 200,
  headers = new Headers(),
  scriptNonce?: string,
): Response {
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  const scriptPolicy = scriptNonce
    ? `script-src 'nonce-${scriptNonce}'; connect-src 'self'; `
    : "";
  headers.set("content-security-policy", `${scriptPolicy}default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  return new Response(content, { status, headers });
}

function createScriptNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

function getOAuthQuery(request: Request): string {
  const url = new URL(request.url);
  return url.searchParams.get("oauth_query") ?? url.search.slice(1);
}

async function verifyOAuthQuery(oauthQuery: string): Promise<URLSearchParams | null> {
  const { secret } = await auth.$context;
  if (!(await verifyOAuthQueryParams(oauthQuery, secret))) return null;
  return new URLSearchParams(oauthQuery);
}

function logOAuthStage(
  correlationId: string,
  stage: OAuthDiagnosticStage,
  httpStatus: number | null,
  errorCategory: OAuthErrorCategory | null,
): void {
  console.info({ correlationId, stage, httpStatus, errorCategory });
}

function isExpectedOrganizationContinuation(params: URLSearchParams): boolean {
  return Boolean(
    params.get("client_id") &&
    params.get("redirect_uri") &&
    params.get("response_type") === "code" &&
    params.get("code_challenge") &&
    params.get("code_challenge_method") === "S256" &&
    params.getAll("resource").length === 1 &&
    params.get("resource") === MCP_RESOURCE &&
    params.getAll("scope").length === 1 &&
    params.get("scope")?.split(/\s+/).filter(Boolean).every((scope) =>
      scope === "openid" ||
      scope === "offline_access" ||
      scope === "mcp:read" ||
      scope === "mcp:write" ||
      scope === "mcp:admin",
    ) === true,
  );
}

function callbackHostnames(redirectUris: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(redirectUris);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  return [...new Set(parsed.flatMap((redirectUri: unknown) => {
    if (typeof redirectUri !== "string") return [];
    try {
      const callback = new URL(redirectUri);
      return [callback.hostname || callback.host || `${callback.protocol} (custom scheme)`];
    } catch {
      return [];
    }
  }))];
}

function signInForm(oauthQuery: string, message?: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Sign in</title></head><body><main><h1>Sign in</h1>${message ? `<p role="alert">${escapeHtml(message)}</p>` : ""}<form method="post" action="/sign-in"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>${oauthQuery ? `<input type="hidden" name="oauth_query" value="${escapeHtml(oauthQuery)}">` : ""}<button type="submit">Sign in</button></form><hr><h2>Create account</h2><form method="post" action="/sign-up"><label for="su-email">Email</label><input id="su-email" name="email" type="email" autocomplete="username" required><label for="su-name">Name</label><input id="su-name" name="name" type="text" autocomplete="name" required><label for="su-password">Password</label><input id="su-password" name="password" type="password" autocomplete="new-password" required><button type="submit">Create account</button></form></main></body></html>`;
}

function hasAllowedPostOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === "null") {
    return request.headers.get("sec-fetch-site") === "same-origin";
  }
  if (!origin) return false;

  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

async function signInPage(request: Request): Promise<Response> {
  if (request.method === "GET") {
    const oauthQuery = getOAuthQuery(request);
    if (oauthQuery && !(await verifyOAuthQuery(oauthQuery))) {
      return new Response("Invalid or expired OAuth request.", { status: 400 });
    }
    return htmlResponse(signInForm(oauthQuery));
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

  if (!hasAllowedPostOrigin(request)) {
    return new Response("Forbidden", { status: 403 });
  }
  const form = await request.formData();
  const email = form.get("email");
  const password = form.get("password");
  const oauthQuery = form.get("oauth_query");
  if (typeof email !== "string" || typeof password !== "string" ||
      (oauthQuery !== null && typeof oauthQuery !== "string")) {
    return htmlResponse(signInForm(typeof oauthQuery === "string" ? oauthQuery : "", "Enter a valid email and password."), 400);
  }

  const verifiedQuery = typeof oauthQuery === "string" && oauthQuery
    ? await verifyOAuthQuery(oauthQuery)
    : null;
  if (oauthQuery && !verifiedQuery) {
    return new Response("Invalid or expired OAuth request.", { status: 400 });
  }

  const signInResponse = await auth.handler(
    new Request(new URL("/api/auth/sign-in/email", env.BETTER_AUTH_URL), {
      method: "POST",
      headers: {
        origin: new URL(request.url).origin,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ email, password }),
    }),
  );
  if (!signInResponse.ok) {
    return htmlResponse(signInForm(typeof oauthQuery === "string" ? oauthQuery : "", "Sign-in failed. Check your email and password."), 401);
  }

  const responseHeaders = new Headers(signInResponse.headers);
  responseHeaders.delete("content-type");
  responseHeaders.delete("content-length");
  responseHeaders.set("cache-control", "no-store");
  if (verifiedQuery) {
    // The provider signs the full OAuth query. Verify first, then remove only
    // its signature envelope before resuming through the authorize endpoint.
    for (const name of ["sig", "exp", "ba_iat", "ba_param", "ba_pl"]) {
      verifiedQuery.delete(name);
    }
    const authorizeUrl = new URL("/api/auth/oauth2/authorize", env.BETTER_AUTH_URL);
    authorizeUrl.search = verifiedQuery.toString();
    responseHeaders.set("location", authorizeUrl.toString());
    return new Response(null, { status: 303, headers: responseHeaders });
  }

  return htmlResponse("<!doctype html><html><head><meta charset=\"utf-8\"><title>Signed in</title></head><body><p>You are signed in. You may return to your MCP client.</p></body></html>", 200, responseHeaders);
}

async function signUpPage(request: Request): Promise<Response> {
  if (request.method === "GET") {
    return htmlResponse(`<!doctype html><html><head><meta charset="utf-8"><title>Sign up</title></head><body><main><h1>Create account</h1><form method="post" action="/sign-up"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required><label for="name">Name</label><input id="name" name="name" type="text" autocomplete="name" required><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="new-password" required><button type="submit">Create account</button></form><p><a href="/sign-in">Already have an account? Sign in</a></p></main></body></html>`);
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!hasAllowedPostOrigin(request)) return new Response("Forbidden", { status: 403 });
  const form = await request.formData();
  const email = form.get("email");
  const name = form.get("name");
  const password = form.get("password");
  if (typeof email !== "string" || typeof name !== "string" || typeof password !== "string") {
    return htmlResponse(`<!doctype html><html><head><meta charset="utf-8"><title>Sign up</title></head><body><main><h1>Create account</h1><p role="alert">Enter a valid email, name and password.</p><form method="post" action="/sign-up"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required><label for="name">Name</label><input id="name" name="name" type="text" autocomplete="name" required><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="new-password" required><button type="submit">Create account</button></form></main></body></html>`, 400);
  }
  const signUpResponse = await auth.handler(
    new Request(new URL("/api/auth/sign-up/email", env.BETTER_AUTH_URL), {
      method: "POST",
      headers: {
        origin: new URL(request.url).origin,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ email, password, name }),
    }),
  );
  if (!signUpResponse.ok) {
    const errorBody = await signUpResponse.text();
    return htmlResponse(`<!doctype html><html><head><meta charset="utf-8"><title>Sign up</title></head><body><main><h1>Create account</h1><p role="alert">Sign-up failed: ${escapeHtml(errorBody)}</p><form method="post" action="/sign-up"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required><label for="name">Name</label><input id="name" name="name" type="text" autocomplete="name" required><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="new-password" required><button type="submit">Create account</button></form></main></body></html>`, 400);
  }
  return htmlResponse(`<!doctype html><html><head><meta charset="utf-8"><title>Account created</title></head><body><main><h1>Account created</h1><p>You can now <a href="/sign-in">sign in</a> with your new account.</p></main></body></html>`, 200);
}

async function consentPage(request: Request, correlationId: string): Promise<Response> {
  let session: Awaited<ReturnType<typeof auth.api.getSession>>;
  try {
    session = await auth.api.getSession({ headers: request.headers });
  } catch (error) {
    logOAuthStage(correlationId, "consent_validation_failed", 500, "session_lookup_exception");
    throw error;
  }
  if (!session) {
    logOAuthStage(correlationId, "consent_validation_failed", 401, "session_missing");
    return new Response("Sign in before reviewing this authorization request.", { status: 401 });
  }

  if (request.method === "GET") {
    const oauthQuery = getOAuthQuery(request);
    let verifiedQuery: URLSearchParams | null;
    try {
      verifiedQuery = oauthQuery ? await verifyOAuthQuery(oauthQuery) : null;
    } catch (error) {
      logOAuthStage(correlationId, "consent_validation_failed", 500, "signature_verification_exception");
      throw error;
    }
    if (!verifiedQuery) {
      logOAuthStage(correlationId, "consent_validation_failed", 400, "invalid_signature");
      return new Response("Invalid or expired OAuth request.", { status: 400 });
    }
    logOAuthStage(correlationId, "consent_validation_passed", null, null);

    const clientId = verifiedQuery.get("client_id");
    if (!clientId) return new Response("The OAuth request has no client ID.", { status: 400 });
    const client = await env.DB.prepare(
      "SELECT name, userId, referenceId, redirectUris FROM oauthClient WHERE clientId = ? AND (disabled IS NULL OR disabled = 0) LIMIT 1",
    )
      .bind(clientId)
      .first<{
        name: string | null;
        userId: string | null;
        referenceId: string | null;
        redirectUris: string;
      }>();
    if (!client) return new Response("Unknown OAuth client.", { status: 400 });

    const isUnownedClient = client.userId === null && client.referenceId === null;
    const identityWarning = isUnownedClient
      ? "<p><strong>Unverified application</strong></p>"
      : "<p>This application's identity has not been independently verified.</p>";
    const callbackHosts = callbackHostnames(client.redirectUris);
    const callbackHostList = callbackHosts.length
      ? `<ul>${callbackHosts.map((host) => `<li>${escapeHtml(host)}</li>`).join("")}</ul>`
      : "<p>No callback hostname is available.</p>";
    const scopes = (verifiedQuery.get("scope") ?? "").split(/\s+/).filter(Boolean);
    const scopeList = scopes.length
      ? `<ul>${scopes.map((scope) => `<li>${escapeHtml(scope)}</li>`).join("")}</ul>`
      : "<p>No scopes requested.</p>";
    const scriptNonce = createScriptNonce();
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Authorize MCP access</title></head><body><main><h1>Authorize access</h1>${identityWarning}<p>Application name (supplied by the client, not verified): <strong>${escapeHtml(client.name ?? clientId)}</strong></p><p>Registered callback hostnames:</p>${callbackHostList}<p>Requested scopes:</p>${scopeList}<form id="consent-form" method="post" action="/consent"><input type="hidden" name="oauth_query" value="${escapeHtml(oauthQuery)}"><button type="submit" name="decision" value="deny">Deny</button><button type="submit" name="decision" value="accept">Accept</button></form><p id="consent-error" role="alert"></p><script nonce="${scriptNonce}">const form=document.getElementById("consent-form");const error=document.getElementById("consent-error");form.addEventListener("submit",async(event)=>{event.preventDefault();const submitter=event.submitter;if(!(submitter instanceof HTMLButtonElement))return;const body=new URLSearchParams();new FormData(form).forEach((value,key)=>{if(typeof value==="string")body.append(key,value)});body.set(submitter.name,submitter.value);try{const response=await fetch(form.action,{method:"POST",headers:{"accept":"application/json","content-type":"application/x-www-form-urlencoded"},body});const result=await response.json().catch(()=>null);if(response.ok&&result&&typeof result==="object"&&result.redirect===true&&typeof result.url==="string"){window.location.assign(result.url);return}error.textContent="Could not complete authorization. Try again or sign in again."}catch{error.textContent="Could not reach the authorization server. Try again."}});</script></main></body></html>`;
    return htmlResponse(html, 200, new Headers(), scriptNonce);
  }

  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!hasAllowedPostOrigin(request)) {
    logOAuthStage(correlationId, "consent_validation_failed", 403, "origin_rejected");
    return new Response("Forbidden", { status: 403 });
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch (error) {
    logOAuthStage(correlationId, "consent_validation_failed", 500, "form_parse_exception");
    throw error;
  }
  const decision = form.get("decision");
  const oauthQuery = form.get("oauth_query");
  if ((decision !== "accept" && decision !== "deny") || typeof oauthQuery !== "string") {
    logOAuthStage(correlationId, "consent_validation_failed", 400, "invalid_form");
    return new Response("A valid consent decision is required.", { status: 400 });
  }
  let verifiedOAuthQuery: URLSearchParams | null;
  try {
    verifiedOAuthQuery = await verifyOAuthQuery(oauthQuery);
  } catch (error) {
    logOAuthStage(correlationId, "consent_validation_failed", 500, "signature_verification_exception");
    throw error;
  }
  if (!verifiedOAuthQuery) {
    logOAuthStage(correlationId, "consent_validation_failed", 400, "invalid_signature");
    return new Response("Invalid or expired OAuth request.", { status: 400 });
  }
  logOAuthStage(correlationId, "consent_validation_passed", null, null);

  const consentRequest = new Request(new URL("/api/auth/oauth2/consent", env.BETTER_AUTH_URL), {
    method: "POST",
    headers: {
      cookie: request.headers.get("cookie") ?? "",
      origin: new URL(request.url).origin,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ accept: decision === "accept", oauth_query: oauthQuery }),
  });
  logOAuthStage(correlationId, "better_auth_consent_handler_entered", null, null);
  let consentResponse: Response;
  try {
    consentResponse = await auth.handler(consentRequest);
  } catch (error) {
    logOAuthStage(correlationId, "better_auth_consent_handler_failed", 500, "handler_exception");
    throw error;
  }
  logOAuthStage(
    correlationId,
    "better_auth_consent_handler_returned",
    consentResponse.status,
    consentResponse.ok ? null : "handler_non_success",
  );
  if (!consentResponse.ok) {
    return new Response("The authorization decision could not be processed.", { status: consentResponse.status });
  }
  let result: unknown;
  try {
    result = await consentResponse.json();
  } catch (error) {
    logOAuthStage(correlationId, "better_auth_consent_handler_failed", 500, "invalid_handler_response");
    throw error;
  }
  if (!isRecord(result) || result.redirect !== true || typeof result.url !== "string") {
    logOAuthStage(correlationId, "better_auth_consent_handler_failed", 502, "invalid_continuation");
    return new Response("The authorization server returned an invalid continuation.", { status: 502 });
  }
  const redirectTarget = new URL(result.url, request.url);
  const returnsJson = request.headers.get("accept")?.includes("application/json") ?? false;
  const responseStatus = returnsJson ? 200 : 303;
  const responseHeaders = new Headers({ "cache-control": "no-store" });
  for (const cookie of consentResponse.headers.getSetCookie()) {
    responseHeaders.append("set-cookie", cookie);
  }
  logOAuthStage(correlationId, "consent_response_returned", responseStatus, null);
  if (returnsJson) {
    return Response.json({ redirect: true, url: redirectTarget.toString() }, { headers: responseHeaders });
  }
  responseHeaders.set("location", redirectTarget.toString());
  return new Response(null, { status: 303, headers: responseHeaders });
}

async function tokenEndpoint(request: Request, correlationId: string): Promise<Response> {
  logOAuthStage(correlationId, "token_endpoint_entered", null, null);
  let response: Response;
  try {
    response = await auth.handler(request);
  } catch (error) {
    logOAuthStage(correlationId, "token_endpoint_failed", 500, "token_endpoint_exception");
    throw error;
  }
  logOAuthStage(
    correlationId,
    "token_endpoint_returned",
    response.status,
    response.ok ? null : "token_endpoint_non_success",
  );
  return response;
}

async function processOrganizationSelection(
  request: Request,
  organizationId: string,
  oauthQuery: string,
): Promise<Response> {
  const verifiedQuery = await verifyOAuthQuery(oauthQuery);
  if (!verifiedQuery || !isExpectedOrganizationContinuation(verifiedQuery)) {
    return new Response("Invalid or expired organization authorization request.", { status: 400 });
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Sign in to choose a company.", { status: 401 });
  const membership = await env.DB.prepare(
    "SELECT 1 AS found FROM member WHERE userId = ? AND organizationId = ? LIMIT 1",
  )
    .bind(session.user.id, organizationId)
    .first<{ found: number }>();
  if (!membership) return new Response("You are not a member of that company.", { status: 403 });

  await auth.api.setActiveOrganization({
    headers: request.headers,
    body: { organizationId },
  });

  // Continue through Better Auth's signed OAuth continuation endpoint.
  const continueResponse = await auth.handler(
    new Request(new URL("/api/auth/oauth2/continue", env.BETTER_AUTH_URL), {
      method: "POST",
      headers: {
        cookie: request.headers.get("cookie") ?? "",
        origin: new URL(request.url).origin,
        "content-type": "application/json",
      },
      body: JSON.stringify({ postLogin: true, oauth_query: oauthQuery }),
    }),
  );
  if (!continueResponse.ok) return continueResponse;
  const continuation: unknown = await continueResponse.json();
  if (!isRecord(continuation) || continuation.redirect !== true || typeof continuation.url !== "string") {
    return new Response("OAuth continuation could not be resumed.", { status: 502 });
  }
  // Clear the fallback cookie after successful use.
  const redirectTarget = new URL(continuation.url, request.url).toString();
  const returnsJson = request.headers.get("accept")?.includes("application/json") ?? false;
  const responseHeaders = new Headers({ "cache-control": "no-store" });
  responseHeaders.append("set-cookie", `oauth_query=; Path=${ORGANIZATION_SELECTION_PAGE}; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
  if (returnsJson) {
    return Response.json({ redirect: true, url: redirectTarget }, { headers: responseHeaders });
  }
  responseHeaders.set("location", redirectTarget);
  return new Response(null, { status: 303, headers: responseHeaders });
}

async function organizationSelectionPage(request: Request): Promise<Response> {
  if (request.method === "POST") {
    if (!hasAllowedPostOrigin(request)) {
      return new Response("Forbidden", { status: 403 });
    }

    const form = await request.formData();
    const organizationId = form.get("organizationId");
    // Prefer the form field; fall back to the cookie when the browser does not
    // submit the hidden input (e.g. some webviews drop long hidden values).
    let oauthQuery = form.get("oauth_query");
    if (typeof oauthQuery !== "string") {
      const cookieHeader = request.headers.get("cookie") ?? "";
      const match = cookieHeader.match(/(?:^|;\s*)oauth_query=([^;]+)/);
      if (match) oauthQuery = decodeURIComponent(match[1]);
    }
    if (typeof organizationId !== "string" || typeof oauthQuery !== "string") {
      return new Response("Organization selection is required.", { status: 400 });
    }
    return processOrganizationSelection(request, organizationId, oauthQuery);
  }

  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });

  const url = new URL(request.url);
  // Handle GET-based selection (fallback for browsers that don't submit POST forms).
  const organizationId = url.searchParams.get("organizationId");
  if (organizationId) {
    let oauthQuery = url.searchParams.get("oauth_query");
    if (!oauthQuery) {
      const cookieHeader = request.headers.get("cookie") ?? "";
      const match = cookieHeader.match(/(?:^|;\s*)oauth_query=([^;]+)/);
      if (match) oauthQuery = decodeURIComponent(match[1]);
    }
    if (oauthQuery) {
      return processOrganizationSelection(request, organizationId, oauthQuery);
    }
  }

  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const oauthQuery = getOAuthQuery(request);
  const verifiedQuery = oauthQuery ? await verifyOAuthQuery(oauthQuery) : null;
  if (!verifiedQuery || !isExpectedOrganizationContinuation(verifiedQuery)) {
    return new Response("Invalid or expired organization authorization request.", { status: 400 });
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Sign in to choose a company.", { status: 401 });

  const organizations = await env.DB.prepare(
    `SELECT organization.id AS id, organization.name AS name
     FROM member
     INNER JOIN organization ON organization.id = member.organizationId
     WHERE member.userId = ?
     ORDER BY organization.name, organization.id`,
  )
    .bind(session.user.id)
    .all<OrganizationChoice>();
  // Store the signed OAuth query in a cookie so the handler can recover
  // it even when the browser does not submit form fields (some webviews
  // truncate or drop hidden inputs).
  const links = organizations.results
    .map((organization) => `<p><a href="${ORGANIZATION_SELECTION_PAGE}?organizationId=${encodeURIComponent(organization.id)}&oauth_query=${encodeURIComponent(oauthQuery)}">${escapeHtml(organization.name)}</a></p>`)
    .join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Choose a company</title></head><body><main><h1>Choose a company</h1><p>Select the company this MCP connection will use.</p>${links}</main></body></html>`;
  const responseHeaders = new Headers();
  // Reconstruct the same security headers that htmlResponse sets.
  responseHeaders.set("content-type", "text/html; charset=utf-8");
  responseHeaders.set("cache-control", "no-store");
  responseHeaders.set("content-security-policy", "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  responseHeaders.set("referrer-policy", "no-referrer");
  responseHeaders.set("x-content-type-options", "nosniff");
  // Set a short-lived cookie with the signed query as a fallback.
  responseHeaders.append("set-cookie", `oauth_query=${encodeURIComponent(oauthQuery)}; Path=${ORGANIZATION_SELECTION_PAGE}; HttpOnly; Secure; SameSite=Lax; Max-Age=300`);
  return new Response(html, { status: 200, headers: responseHeaders });
}

function getAuthorizationContext(context: unknown): AuthorizationContext {
  const authInfo = isRecord(context) && isRecord(context.http)
    ? context.http.authInfo
    : isRecord(context)
      ? context.authInfo
      : undefined;
  if (!isRecord(authInfo) || !isRecord(authInfo.extra)) {
    throw new Error("Authenticated request context is unavailable.");
  }
  const authorizationContext = authInfo.extra.authorizationContext;
  if (
    !isRecord(authorizationContext) ||
    typeof authorizationContext.userId !== "string" ||
    typeof authorizationContext.organizationId !== "string" ||
    typeof authorizationContext.role !== "string"
  ) {
    throw new Error("Verified organization membership context is unavailable.");
  }
  return authorizationContext as AuthorizationContext;
}

export function createServer(options?: { createDatabase?: (tier: "shared" | "enterprise") => TenantDatabase; workflow?: any }) {
  const dbFactory = options?.createDatabase ?? createDatabase;
  const workflowBinding = options && "workflow" in options ? options.workflow : env.GENERATE_SALES_REPORT;
  const server = new McpServer({ name: "learn-mcp-step-21", version: "1.0.0" });

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description: "Lists the names, email addresses, and roles of members in your company. Admins only.",
      inputSchema: {},
      outputSchema: {
        members: z.array(
          z.object({
            name: z.string(),
            email: z.string(),
            role: z.string(),
            joinedAt: z.string(),
          }),
        ),
      },
      annotations: { readOnlyHint: true },
    },
    async (_args, context) => {
      const authorizationContext = getAuthorizationContext(context);
      const result = await env.DB.prepare(
        `SELECT listedUser.name AS name,
                listedUser.email AS email,
                listedMember.role AS role,
                listedMember.createdAt AS joinedAt
         FROM member AS currentMember
         INNER JOIN member AS listedMember
           ON listedMember.organizationId = currentMember.organizationId
         INNER JOIN user AS listedUser
           ON listedUser.id = listedMember.userId
         WHERE currentMember.organizationId = ?
           AND currentMember.userId = ?
           AND currentMember.role = 'admin'
         ORDER BY listedMember.createdAt, listedUser.name`,
      )
        .bind(authorizationContext.organizationId, authorizationContext.userId)
        .all<CompanyMemberRow>();

      if (result.results.length === 0) {
        return {
          isError: true,
          content: [{ type: "text", text: "403 Forbidden: only current organization admins can list members." }],
          structuredContent: { error: "FORBIDDEN" },
        };
      }

      const members = result.results;
      return {
        content: [{ type: "text", text: `Found ${members.length} company member(s).` }],
        structuredContent: { members },
      };
    },
  );

  registerBusinessTools(server, getAuthorizationContext);

  // Advertise the MCP Tasks extension.
  server.server.registerCapabilities({ extensions: { "io.modelcontextprotocol/tasks": {} } });
  // Advertise the MCP Events extension (beta; client support is still rolling out).
  server.server.registerCapabilities({ extensions: { "io.modelcontextprotocol/events": {} } });

  // -----------------------------------------------------------------------
  // MCP Tasks handlers: tasks/get, tasks/update, tasks/cancel, tasks/list.
  // Each task id maps to a Cloudflare Workflow instance (durable, tenant-scoped).
  // -----------------------------------------------------------------------
  const mapWorkflowStatus = (wf: string, dbStatus: string): string => {
    if (dbStatus === "cancelled") return "cancelled";
    if (dbStatus === "failed") return "failed";
    if (dbStatus === "published" || dbStatus === "completed") return "completed";
    if (dbStatus === "input_required") return "input_required";
    if (wf === "complete") return dbStatus === "published" ? "completed" : "working";
    if (wf === "errored" || wf === "terminated") return wf === "terminated" ? "cancelled" : "failed";
    return "working";
  };

  server.server.setRequestHandler(
    "tasks/get",
    {
      params: z.object({ taskId: z.string().min(1) }),
      result: z.object({
        task: z.object({
          taskId: z.string(),
          status: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
          statusMessage: z.string().optional(),
          createdAt: z.string(),
          lastUpdatedAt: z.string(),
          ttl: z.number().optional(),
          pollInterval: z.number().optional(),
        }),
      }),
    },
    async ({ taskId }, ctx) => {
      const authCtx = getAuthorizationContext(ctx);
      const orgId = authCtx.organizationId;
      const tier = authCtx.tier;
      const db = dbFactory(tier);
      const rows = await forTenant(db, orgId, async (client) => {
        return client.query(SELECT_REPORT_SQL, [taskId, orgId]);
      });
      // Foreign or missing task: same answer, no existence leak.
      if (rows.length === 0) {
        throw new Error("Task not found.");
      }
      const row = rows[0];
      const dbStatus = String(row.status ?? "running");

      const binding = workflowBinding;
      let wfStatus = dbStatus;
      let statusMessage = String(row.status ?? "");
      if (binding) {
        try {
          const instance = await binding.get(taskId);
          const s = await instance.status();
          wfStatus = s.status;
          if (s.error?.message) statusMessage = s.error.message;
        } catch {
          // Fall back to the database row.
        }
      }

      const taskStatus = mapWorkflowStatus(wfStatus, dbStatus);
      if (taskStatus === "input_required") {
        statusMessage = statusMessage || "Awaiting confirmation before running.";
      }

      return {
        task: {
          taskId,
          status: taskStatus as "working" | "input_required" | "completed" | "failed" | "cancelled",
          statusMessage,
          createdAt: String(row.created_at ?? new Date().toISOString()),
          lastUpdatedAt: String(row.updated_at ?? new Date().toISOString()),
          ttl: 86400000,
          pollInterval: 2000,
        },
      };
    },
  );

  server.server.setRequestHandler(
    "tasks/cancel",
    {
      params: z.object({ taskId: z.string().min(1) }),
      result: z.object({}),
    },
    async ({ taskId }, ctx) => {
      const authCtx = getAuthorizationContext(ctx);
      const orgId = authCtx.organizationId;
      const tier = authCtx.tier;
      const db = dbFactory(tier);
      const rows = await forTenant(db, orgId, async (client) => {
        return client.query(SELECT_REPORT_SQL, [taskId, orgId]);
      });
      if (rows.length === 0) {
        throw new Error("Task not found.");
      }

      const binding = workflowBinding;
      if (binding) {
        try {
          const instance = await binding.get(taskId);
          await instance.terminate();
        } catch {
          // Already finished or missing; ignore.
        }
      }
      await forTenant(db, orgId, async (client) => {
        await client.query(UPDATE_REPORT_STATUS_SQL, ["cancelled", JSON.stringify({ cancelled: true }), taskId, orgId]);
      });
      return {};
    },
  );

  server.server.setRequestHandler(
    "tasks/update",
    {
      params: z.object({
        taskId: z.string().min(1),
        inputResponses: z.record(z.string(), z.unknown()).optional(),
      }),
      result: z.object({}),
    },
    async ({ taskId, inputResponses }, ctx) => {
      const authCtx = getAuthorizationContext(ctx);
      const orgId = authCtx.organizationId;
      const userId = authCtx.userId;
      const tier = authCtx.tier;
      const db = dbFactory(tier);
      const rows = await forTenant(db, orgId, async (client) => {
        return client.query(SELECT_REPORT_SQL, [taskId, orgId]);
      });
      if (rows.length === 0) {
        throw new Error("Task not found.");
      }
      const row = rows[0];
      if (String(row.status) !== "input_required") {
        throw new Error("Task is not awaiting input.");
      }

      // Authority re-check: the user must still be a member.
      const membership = await env.DB.prepare(
        "SELECT 1 AS found FROM member WHERE userId = ? AND organizationId = ? LIMIT 1",
      )
        .bind(userId, orgId)
        .first<{ found: number }>();
      if (!membership) {
        // Cancel the task instead of continuing.
        const binding = workflowBinding;
        if (binding) {
          try {
            const instance = await binding.get(taskId);
            await instance.terminate();
          } catch {
            // ignore
          }
        }
        await forTenant(db, orgId, async (client) => {
          await client.query(UPDATE_REPORT_STATUS_SQL, [
            "cancelled",
            JSON.stringify({ cancelled: true, reason: "user_removed" }),
            taskId,
            orgId,
          ]);
        });
        return {};
      }

      // Determine confirmation from inputResponses.
      const responses = inputResponses ?? {};
      let confirmed = false;
      for (const value of Object.values(responses)) {
        if (isRecord(value) && (value as Record<string, unknown>).confirmed === true) {
          confirmed = true;
        }
        if (value === true) confirmed = true;
      }

      const binding = workflowBinding;
      if (binding) {
        try {
          const instance = await binding.get(taskId);
          await instance.sendEvent({ type: "confirm-report", payload: { confirmed, confirmedBy: userId } });
        } catch {
          // ignore
        }
      }

      if (!confirmed) {
        await forTenant(db, orgId, async (client) => {
          await client.query(UPDATE_REPORT_STATUS_SQL, [
            "cancelled",
            JSON.stringify({ cancelled: true, reason: "declined" }),
            taskId,
            orgId,
          ]);
        });
      }
      return {};
    },
  );

  server.server.setRequestHandler(
    "tasks/list",
    {
      params: z.object({ cursor: z.string().optional() }),
      result: z.object({
        tasks: z.array(
          z.object({
            taskId: z.string(),
            status: z.string(),
            createdAt: z.string(),
            lastUpdatedAt: z.string(),
          }),
        ),
        nextCursor: z.string().optional(),
      }),
    },
    async (_params, ctx) => {
      const authCtx = getAuthorizationContext(ctx);
      const orgId = authCtx.organizationId;
      const tier = authCtx.tier;
      const db = dbFactory(tier);
      const rows = await forTenant(db, orgId, async (client) => {
        return client.query(LIST_REPORTS_SQL, [orgId]);
      });
      const tasks = rows.map((row) => ({
        taskId: String(row.report_id),
        status: String(row.status ?? "running"),
        createdAt: String(row.created_at ?? new Date().toISOString()),
        lastUpdatedAt: String(row.updated_at ?? new Date().toISOString()),
      }));
      return { tasks, nextCursor: undefined };
    },
  );

  // Attach the Skills over MCP extension (shared + per-company skills).
  // Must run before the server connects; createMcpHandler creates per-request
  // servers, so this is safe.
  createSkillsExtension().attach(server);

  // Register MCP Apps widget resources (ui://)
  for (const [name, uri] of Object.entries(WIDGET_URIS)) {
    const html = WIDGET_HTML[name];
    registerAppResource(
      server,
      name,
      uri,
      { description: `Interactive ${name} widget` },
      async () => ({
        contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }],
      }),
    );
  }

  return server;
}

const handler = createMcpHandler(() => createServer(), { legacy: "stateless" });

const authenticatedMcpHandler = requireMcpAuth(
  auth,
  async (request, accessTokenClaims) => {
    const userId = typeof accessTokenClaims.sub === "string" ? accessTokenClaims.sub : "";
    const organizationId = typeof accessTokenClaims.organizationId === "string"
      ? accessTokenClaims.organizationId
      : "";
    if (!userId || !organizationId) return forbiddenResponse();

    const authorizationContext = await resolveAuthorizationContext(userId, organizationId);
    if (!authorizationContext) return forbiddenResponse();

    const bearerToken = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    const rawScope = accessTokenClaims.scope;
    const scopes = typeof rawScope === "string" ? rawScope.split(/\s+/).filter(Boolean) : [];
    const audience = accessTokenClaims.aud;

    return handler.fetch(request, {
      authInfo: {
        token: bearerToken,
        clientId: typeof accessTokenClaims.azp === "string" ? accessTokenClaims.azp : "",
        scopes,
        expiresAt: typeof accessTokenClaims.exp === "number" ? accessTokenClaims.exp : undefined,
        resource: typeof audience === "string" ? new URL(audience) : undefined,
        extra: { accessTokenClaims, authorizationContext },
      },
    });
  },
  { resource: MCP_RESOURCE },
);

const ACCEPT_INVITATION_PAGE = "/accept-invitation";

function invitationHtml(title: string, body: string, status = 200): Response {
  return htmlResponse(
    `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>` +
      `<body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`,
    status,
  );
}

/**
 * The signed-in page where an invitee accepts an invitation.
 *
 * An MCP tool call has no browser session, so it cannot call Better Auth's
 * session-authorized accept endpoint. This page has one: Better Auth checks
 * that the signed-in account's email matches the invitation before it adds the
 * membership, so the invitation id is not a bearer capability on its own.
 */
async function acceptInvitationPage(request: Request): Promise<Response> {
  if (request.method === "GET") {
    const invitationId = new URL(request.url).searchParams.get("id");
    if (!invitationId) {
      return invitationHtml("Invitation not found", "<p>This link is missing its invitation id.</p>", 400);
    }

    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) {
      return invitationHtml(
        "Sign in first",
        `<p>Sign in with the email address the invitation was sent to, then open this link again.</p>` +
          `<p><a href="/sign-in">Sign in</a></p>`,
        401,
      );
    }

    let invitation: Awaited<ReturnType<typeof auth.api.getInvitation>>;
    try {
      invitation = await auth.api.getInvitation({ query: { id: invitationId }, headers: request.headers });
    } catch (error) {
      const failure = typeof error === "object" && error !== null ? (error as { body?: unknown }).body : undefined;
      const code =
        typeof failure === "object" && failure !== null && typeof (failure as { code?: unknown }).code === "string"
          ? (failure as { code: string }).code
          : "";
      const message =
        typeof failure === "object" && failure !== null && typeof (failure as { message?: unknown }).message === "string"
          ? (failure as { message: string }).message
          : "This invitation does not exist or has expired.";
      // Better Auth answers FORBIDDEN when the signed-in account is not the
      // recipient, so that stays a 403 rather than looking like a missing link.
      const status = code.includes("NOT_FOUND") || code === "BAD_REQUEST" ? 404 : 403;
      return invitationHtml(status === 404 ? "Invitation not found" : "Not your invitation", `<p>${escapeHtml(message)}</p>`, status);
    }

    if (invitation.status !== "pending") {
      return invitationHtml(
        "Invitation already used",
        `<p>This invitation is <strong>${escapeHtml(invitation.status)}</strong>.</p>`,
        409,
      );
    }

    return invitationHtml(
      "Accept invitation",
      `<p>You are signed in as <strong>${escapeHtml(session.user.email)}</strong>.</p>` +
        `<p>This invitation joins <strong>${escapeHtml(invitation.organizationName ?? "a company")}</strong>` +
        ` with the <strong>${escapeHtml(invitation.role ?? "member")}</strong> role.</p>` +
        `<form method="post" action="${ACCEPT_INVITATION_PAGE}">` +
        `<input type="hidden" name="invitation_id" value="${escapeHtml(invitation.id)}" />` +
        `<button type="submit">Accept invitation</button></form>`,
    );
  }

  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!hasAllowedPostOrigin(request)) return new Response("Forbidden", { status: 403 });

  const form = await request.formData();
  const invitationId = form.get("invitation_id");
  if (typeof invitationId !== "string" || invitationId.length === 0) {
    return invitationHtml("Invitation not found", "<p>This request is missing its invitation id.</p>", 400);
  }

  try {
    // Better Auth re-checks the session, the recipient's email, the pending
    // status and the expiry, then creates the membership and makes the company
    // the session's active one.
    const accepted = await auth.api.acceptInvitation({
      body: { invitationId },
      headers: request.headers,
    });
    return invitationHtml(
      "Invitation accepted",
      `<p>You have joined <strong>${escapeHtml(accepted.invitation.organizationId)}</strong>.</p>` +
        `<p>Return to your MCP client and reconnect to work in that company.</p>`,
    );
  } catch (error) {
    const body = typeof error === "object" && error !== null ? (error as { body?: unknown }).body : undefined;
    const message =
      typeof body === "object" && body !== null && typeof (body as { message?: unknown }).message === "string"
        ? (body as { message: string }).message
        : "The invitation could not be accepted.";
    return invitationHtml("Invitation not accepted", `<p>${escapeHtml(message)}</p>`, 400);
  }
}


async function stripeWebhook(request: Request): Promise<Response> {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return new Response("Webhook secret not configured", { status: 500 });
  const signature = request.headers.get("stripe-signature") ?? "";
  const rawBody = await request.text();
  const ok = await verifyWebhookSignature(rawBody, signature, secret);
  if (!ok) return new Response("Invalid signature", { status: 400 });
  let event: { id: string; type: string; created: number; data: { object: any } };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  const db = createDatabase("shared");
  await applyWebhookEvent(event, db);
  return new Response("ok", { status: 200 });
}

export default {
  async queue(batch, env, ctx) {
    for (const message of batch.messages) {
      const body = (message.body ?? {}) as { eventId?: string; orgId?: string };
      const eventId = body.eventId;
      const orgId = body.orgId;
      if (!eventId || !orgId) {
        message.ack();
        continue;
      }
      try {
        const db = createDatabase("shared");
        await forTenant(db, orgId, async (client) => {
          await client.query(
            `UPDATE public.events_outbox SET published_at = now() WHERE id = $1 AND org_id = $2 AND published_at IS NULL`,
            [eventId, orgId],
          );
        });
        message.ack();
      } catch (error) {
        console.error({ event: "event_delivery_failed", eventId, error });
        message.retry();
      }
    }
  },
  fetch(request, env, ctx) {
    const pathname = new URL(request.url).pathname;
    const correlationId = crypto.randomUUID();
    if (pathname === "/mcp") {
      return authenticatedMcpHandler(request);
    }
    if (pathname === "/sign-in") return signInPage(request);
    if (pathname === "/sign-up") return signUpPage(request);
    if (pathname === "/consent") {
      return consentPage(request, correlationId);
    }
    if (pathname === ORGANIZATION_SELECTION_PAGE) return organizationSelectionPage(request);
    if (pathname === ACCEPT_INVITATION_PAGE) return acceptInvitationPage(request);
    if (pathname === "/api/auth/oauth2/token") return tokenEndpoint(request, correlationId);
    if (pathname === "/stripe/webhook" && request.method === "POST") {
      return stripeWebhook(request);
    }
    if (pathname === "/upgrade-success") {
      return new Response("<h1>Upgrade complete</h1><p>You can close this tab and return to the chat.</p>", { headers: { "content-type": "text/html" } });
    }
    if (pathname === "/upgrade-cancel") {
      return new Response("<h1>Upgrade cancelled</h1><p>You can close this tab and return to the chat.</p>", { headers: { "content-type": "text/html" } });
    }
    return auth.handler(request);
  },
} satisfies ExportedHandler<Env>;
