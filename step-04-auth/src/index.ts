import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { auth, MCP_RESOURCE, ORGANIZATION_SELECTION_PAGE } from "./auth";

const CATEGORIES = ["call", "meeting", "follow-up", "general"] as const;
type AuthorizationContext = {
  userId: string;
  organizationId: string;
  role: string;
};

type MembershipRow = {
  organizationId: string;
  role: string;
};

type OrganizationChoice = { id: string; name: string };

type CompanyMemberRow = {
  name: string;
  email: string;
  role: string;
  joinedAt: string;
};

type ConsentDiagnostic = {
  method: string;
  signatureVerificationPassed: boolean;
  queryExpired: boolean;
  exactlyOneSignatureParameter: boolean;
  workerVersionId: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function resolveAuthorizationContext(
  userId: string,
  organizationId: string,
): Promise<AuthorizationContext | null> {
  const membership = await env.DB.prepare(
    `SELECT member.organizationId AS organizationId, member.role AS role
     FROM member
     WHERE member.userId = ?
       AND member.organizationId = ?
     LIMIT 1`,
  )
    .bind(userId, organizationId)
    .first<MembershipRow>();

  if (!membership) return null;
  return { userId, organizationId: membership.organizationId, role: membership.role };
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

function htmlResponse(content: string, status = 200, headers = new Headers()): Response {
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("content-security-policy", "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  return new Response(content, { status, headers });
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

function logConsentDiagnostic(
  request: Request,
  oauthQuery: string | null,
  signatureVerificationPassed: boolean,
  workerVersionId: string | null,
): void {
  const params = new URLSearchParams(oauthQuery ?? "");
  const expValue = params.get("exp");
  const expSeconds = expValue === null ? Number.NaN : Number(expValue);
  const diagnostic: ConsentDiagnostic = {
    method: request.method,
    signatureVerificationPassed,
    queryExpired: Number.isFinite(expSeconds) && expSeconds * 1000 < Date.now(),
    exactlyOneSignatureParameter: params.getAll("sig").length === 1,
    workerVersionId,
  };
  console.info(diagnostic);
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
      scope === "openid" || scope === "offline_access",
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
  return `<!doctype html><html><head><meta charset="utf-8"><title>Sign in</title></head><body><main><h1>Sign in</h1>${message ? `<p role="alert">${escapeHtml(message)}</p>` : ""}<form method="post" action="/sign-in"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>${oauthQuery ? `<input type="hidden" name="oauth_query" value="${escapeHtml(oauthQuery)}">` : ""}<button type="submit">Sign in</button></form></main></body></html>`;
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

async function consentPage(request: Request, workerVersionId: string | null): Promise<Response> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Sign in before reviewing this authorization request.", { status: 401 });

  if (request.method === "GET") {
    const oauthQuery = getOAuthQuery(request);
    const verifiedQuery = oauthQuery ? await verifyOAuthQuery(oauthQuery) : null;
    logConsentDiagnostic(request, oauthQuery || null, verifiedQuery !== null, workerVersionId);
    if (!verifiedQuery) return new Response("Invalid or expired OAuth request.", { status: 400 });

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
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Authorize MCP access</title></head><body><main><h1>Authorize access</h1>${identityWarning}<p>Application name (supplied by the client, not verified): <strong>${escapeHtml(client.name ?? clientId)}</strong></p><p>Registered callback hostnames:</p>${callbackHostList}<p>Requested scopes:</p>${scopeList}<form method="post" action="/consent"><input type="hidden" name="oauth_query" value="${escapeHtml(oauthQuery)}"><button type="submit" name="decision" value="deny">Deny</button><button type="submit" name="decision" value="accept">Accept</button></form></main></body></html>`;
    return htmlResponse(html);
  }

  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!hasAllowedPostOrigin(request)) {
    return new Response("Forbidden", { status: 403 });
  }
  const form = await request.formData();
  const decision = form.get("decision");
  const oauthQuery = form.get("oauth_query");
  if ((decision !== "accept" && decision !== "deny") || typeof oauthQuery !== "string") {
    logConsentDiagnostic(
      request,
      typeof oauthQuery === "string" ? oauthQuery : null,
      false,
      workerVersionId,
    );
    return new Response("A valid consent decision is required.", { status: 400 });
  }
  const verifiedOAuthQuery = await verifyOAuthQuery(oauthQuery);
  logConsentDiagnostic(request, oauthQuery, verifiedOAuthQuery !== null, workerVersionId);
  if (!verifiedOAuthQuery) {
    return new Response("Invalid or expired OAuth request.", { status: 400 });
  }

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
  const consentResponse = await auth.handler(consentRequest);
  if (!consentResponse.ok) {
    return new Response("The authorization decision could not be processed.", { status: consentResponse.status });
  }
  const result: unknown = await consentResponse.json();
  if (!isRecord(result) || result.redirect !== true || typeof result.url !== "string") {
    return new Response("The authorization server returned an invalid continuation.", { status: 502 });
  }
  const redirectHeaders = new Headers({
    location: new URL(result.url, request.url).toString(),
  });
  for (const cookie of consentResponse.headers.getSetCookie()) {
    redirectHeaders.append("set-cookie", cookie);
  }
  return new Response(null, { status: 303, headers: redirectHeaders });
}

async function organizationSelectionPage(request: Request): Promise<Response> {
  if (request.method === "POST") {
    if (!hasAllowedPostOrigin(request)) {
      return new Response("Forbidden", { status: 403 });
    }

    const form = await request.formData();
    const organizationId = form.get("organizationId");
    const oauthQuery = form.get("oauth_query");
    if (typeof organizationId !== "string" || typeof oauthQuery !== "string") {
      return new Response("Organization selection is required.", { status: 400 });
    }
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
    return Response.redirect(new URL(continuation.url, request.url), 303);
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
  const choices = organizations.results
    .map((organization) => `<option value="${escapeHtml(organization.id)}">${escapeHtml(organization.name)}</option>`)
    .join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Choose a company</title></head><body><main><h1>Choose a company</h1><p>Select the company this MCP connection will use.</p><form method="post" action="${ORGANIZATION_SELECTION_PAGE}"><label for="organizationId">Company</label><select id="organizationId" name="organizationId" required>${choices}</select><input type="hidden" name="oauth_query" value="${escapeHtml(oauthQuery)}"><button type="submit">Continue</button></form></main></body></html>`;
  return htmlResponse(html);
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

function notePrefix(context: AuthorizationContext): string {
  return `org:${context.organizationId}:user:${context.userId}:note:`;
}

function noteKey(context: AuthorizationContext, noteId: string): string {
  return `${notePrefix(context)}${noteId}`;
}

const noteShape = {
  id: z.string(),
  title: z.string(),
  body: z.string(),
  category: z.enum(CATEGORIES),
  createdAt: z.string(),
};

type Note = z.infer<z.ZodObject<typeof noteShape>>;
type NoteMeta = { title: string; category: (typeof CATEGORIES)[number] };

function notFound(id: string) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `No note with id "${id}". Call list_notes to see the valid ids, then try again.`,
      },
    ],
  };
}

// Har request par naya server banta hai. Notes KV mein rehte hain, memory mein nahi.
function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });

  // ---------- TOOLS (model chunta hai) ----------
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "Lists saved account notes (id, title, category). Use this first when the user asks what notes exist, or when you need a note's id. It does not return note bodies: call get_note for that.",
      inputSchema: {
        category: z.enum(CATEGORIES).optional().describe("Only list notes in this category"),
      },
      outputSchema: {
        notes: z.array(z.object({ id: z.string(), title: z.string(), category: z.enum(CATEGORIES) })),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ category }, context) => {
      const authorizationContext = getAuthorizationContext(context);
      const prefix = notePrefix(authorizationContext);
      const listed = await env.NOTES.list<NoteMeta>({ prefix });
      const notes = listed.keys
        .map((k) => ({
          id: k.name.slice(prefix.length),
          title: k.metadata?.title ?? "(untitled)",
          category: k.metadata?.category ?? ("general" as const),
        }))
        .filter((n) => !category || n.category === category);
      const text = notes.length
        ? notes.map((n) => `${n.id}: ${n.title} [${n.category}]`).join("\n")
        : "No notes found.";
      return { content: [{ type: "text", text }], structuredContent: { notes } };
    },
  );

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

  server.registerTool(
    "get_note",
    {
      title: "Get note",
      description:
        "Returns one full note (title, body, category, created time) by its id. Use list_notes first if you do not know the id.",
      inputSchema: { id: z.string().min(1).max(64).describe("The note id from list_notes") },
      outputSchema: { note: z.object(noteShape) },
      annotations: { readOnlyHint: true },
    },
    async ({ id }, context) => {
      const authorizationContext = getAuthorizationContext(context);
      const note = await env.NOTES.get<Note>(noteKey(authorizationContext, id), "json");
      if (!note) return notFound(id);
      return {
        content: [{ type: "text", text: `${note.title} [${note.category}]\n${note.body}` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create note",
      description:
        "Saves a new account note, for example a call with a customer or a follow-up to do. Use it when the user asks to remember, save or write down something. Returns the new note with its id.",
      inputSchema: {
        title: z.string().min(1).max(100).describe("Short title, e.g. 'Call with Ali, Karachi Foods'"),
        body: z.string().min(1).max(2000).describe("The note text"),
        category: z.enum(CATEGORIES).default("general").describe("Kind of note"),
      },
      outputSchema: { note: z.object(noteShape) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ title, body, category }, context) => {
      const authorizationContext = getAuthorizationContext(context);
      const note = {
        id: crypto.randomUUID().slice(0, 8),
        title,
        body,
        category,
        createdAt: new Date().toISOString(),
      };
      await env.NOTES.put(noteKey(authorizationContext, note.id), JSON.stringify(note), {
        metadata: { title, category },
      });
      handler.notify.resourcesChanged();
      return {
        content: [{ type: "text", text: `Saved note ${note.id}: ${title}` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete note",
      description:
        "Permanently deletes one note by its id. Only use it when the user clearly asks to delete a note. Use list_notes first if you do not know the id.",
      inputSchema: { id: z.string().min(1).max(64).describe("The note id from list_notes") },
      outputSchema: { id: z.string(), deleted: z.boolean() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }, context) => {
      const authorizationContext = getAuthorizationContext(context);
      const key = noteKey(authorizationContext, id);
      const existing = await env.NOTES.get(key);
      if (existing === null) return notFound(id);
      await env.NOTES.delete(key);
      handler.notify.resourcesChanged();
      return {
        content: [{ type: "text", text: `Deleted note ${id}` }],
        structuredContent: { id, deleted: true },
      };
    },
  );

  // ---------- RESOURCE (app ya user chunta hai) ----------
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async (context) => {
        const authorizationContext = getAuthorizationContext(context);
        const prefix = notePrefix(authorizationContext);
        const listed = await env.NOTES.list<NoteMeta>({ prefix });
        return {
          resources: listed.keys.map((k) => ({
            uri: `note://${k.name.slice(prefix.length)}`,
            name: k.metadata?.title ?? "(untitled)",
            mimeType: "text/plain",
          })),
        };
      },
    }),
    {
      title: "Account note",
      description: "One saved account note. The text holds the note's title, category and body.",
      mimeType: "text/plain",
    },
    async (uri, { id }, context) => {
      const authorizationContext = getAuthorizationContext(context);
      const noteId = Array.isArray(id) ? id[0] : id;
      const note = await env.NOTES.get<Note>(noteKey(authorizationContext, noteId), "json");
      if (!note) {
        throw new Error(`No note with id "${noteId}". Read the resource list to see the valid notes.`);
      }
      return {
        contents: [
          { uri: uri.href, mimeType: "text/plain", text: `${note.title} [${note.category}]\n${note.body}` },
        ],
      };
    },
  );

  // ---------- PROMPT (user chunta hai) ----------
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Ask for a short summary of the saved account notes, optionally for one category.",
      argsSchema: z.object({
        category: z.enum(CATEGORIES).optional().describe("Only summarize notes in this category"),
      }),
    },
    ({ category }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: category
              ? `Use the list_notes tool with category "${category}", read each note with get_note, then write a short summary of them: who each note is about, what was asked, and what is still to do.`
              : `Use the list_notes tool, read each note with get_note, then write a short summary of all my notes: who each note is about, what was asked, and what is still to do.`,
          },
        },
      ],
    }),
  );

  return server;
}

// Handler sirf ek baar, file ke upar banta hai, taake notify uske streams tak pahunche.
const handler = createMcpHandler(createServer, { legacy: "reject" });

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

export default {
  fetch(request, env, ctx) {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/mcp") {
      return authenticatedMcpHandler(request);
    }
    if (pathname === "/sign-in") return signInPage(request);
    if (pathname === "/consent") {
      const versionId = typeof env.VERSION_METADATA?.id === "string"
        ? env.VERSION_METADATA.id
        : null;
      return consentPage(request, versionId);
    }
    if (pathname === ORGANIZATION_SELECTION_PAGE) return organizationSelectionPage(request);
    return auth.handler(request);
  },
} satisfies ExportedHandler<Env>;
