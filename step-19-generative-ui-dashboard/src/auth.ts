import { betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { env } from "cloudflare:workers";

export const MCP_RESOURCE = new URL("/mcp", env.BETTER_AUTH_URL).toString();
export const ORGANIZATION_SELECTION_PAGE = "/select-organization";

type SessionUser = { id: string; name: string };
type PersonalOrganizationRow = {
  organizationId: string;
  metadata: string | null;
  memberUserId: string | null;
};

const PERSONAL_ORGANIZATION_KIND = "personal";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function apiErrorCode(error: unknown): string | undefined {
  if (!isRecord(error) || !isRecord(error.body)) return undefined;
  return typeof error.body.code === "string" ? error.body.code : undefined;
}

function hasPersonalOrganizationMarker(metadata: string | null, userId: string): boolean {
  if (!metadata) return false;

  try {
    const parsed: unknown = JSON.parse(metadata);
    return (
      isRecord(parsed) &&
      parsed.kind === PERSONAL_ORGANIZATION_KIND &&
      parsed.ownerUserId === userId
    );
  } catch {
    return false;
  }
}

async function isOrganizationMember(userId: string, organizationId: string): Promise<boolean> {
  const row = await env.DB.prepare(
    "SELECT 1 AS found FROM member WHERE userId = ? AND organizationId = ? LIMIT 1",
  )
    .bind(userId, organizationId)
    .first<{ found: number }>();
  return row !== null;
}

async function findPersonalOrganization(user: SessionUser, slug: string) {
  return env.DB.prepare(
    `SELECT organization.id AS organizationId,
            organization.metadata AS metadata,
            member.userId AS memberUserId
     FROM organization
     LEFT JOIN member
       ON member.organizationId = organization.id
      AND member.userId = ?
     WHERE organization.slug = ?
     LIMIT 1`,
  )
    .bind(user.id, slug)
    .first<PersonalOrganizationRow>();
}

async function ensurePersonalMember(user: SessionUser, organizationId: string) {
  try {
    await auth.api.addMember({
      body: {
        userId: user.id,
        organizationId,
        role: "admin",
      },
    });
  } catch (error) {
    if (apiErrorCode(error) !== "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION") {
      throw error;
    }
  }

  const verified = await findPersonalOrganization(user, `personal-${user.id}`);
  if (!verified || verified.organizationId !== organizationId || verified.memberUserId !== user.id) {
    throw new Error("Could not verify personal organization membership after reconciliation.");
  }
}

async function ensurePersonalOrganization(user: SessionUser) {
  const slug = `personal-${user.id}`;
  const existing = await findPersonalOrganization(user, slug);
  if (existing) {
    if (!hasPersonalOrganizationMarker(existing.metadata, user.id)) {
      throw new Error(`The personal organization slug "${slug}" is already used by another organization.`);
    }
    if (existing.memberUserId === user.id) return;

    await ensurePersonalMember(user, existing.organizationId);
    return;
  }

  try {
    await auth.api.createOrganization({
      body: {
        name: `${user.name}'s company`,
        slug,
        userId: user.id,
        metadata: { kind: PERSONAL_ORGANIZATION_KIND, ownerUserId: user.id },
      },
    });
  } catch (error) {
    if (apiErrorCode(error) !== "ORGANIZATION_ALREADY_EXISTS") throw error;

    const raced = await findPersonalOrganization(user, slug);
    if (!raced || !hasPersonalOrganizationMarker(raced.metadata, user.id)) throw error;
    if (raced.memberUserId === user.id) return;

    await ensurePersonalMember(user, raced.organizationId);
    return;
  }

  const created = await findPersonalOrganization(user, slug);
  if (!created || !hasPersonalOrganizationMarker(created.metadata, user.id)) {
    throw new Error("Better Auth created no verifiable personal organization.");
  }
  if (created.memberUserId !== user.id) {
    await ensurePersonalMember(user, created.organizationId);
  }
}

export const auth = betterAuth({
  appName: "learn-mcp-step-19",
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins: [env.BETTER_AUTH_URL, env.BETTER_AUTH_URL.replace("https://", "http://"), "http://localhost:8790", "http://127.0.0.1:8790", "https://localhost:8790", "https://claude.ai", "https://claude.com"],
  database: env.DB,
  disabledPaths: ["/token"],
  emailAndPassword: { enabled: true },
  hooks: {
    after: createAuthMiddleware(async (ctx) => {
      const newSession = ctx.context.newSession;
      if (newSession) await ensurePersonalOrganization(newSession.user);
    }),
  },
  plugins: [
    cimd({
      fetchClientMetadataResource: (url, init) => fetch(url, init),
      metadataProfile: "mcp-2026-07-28",
    }),
    jwt({ disableSettingJwtHeader: true }),
    // This server sends no email, so there is no verification link to click.
    // Acceptance still requires a signed-in user whose account email matches the
    // invitation, checked by Better Auth and by /accept-invitation.
    organization({ creatorRole: "admin", requireEmailVerificationOnInvitation: false }),
    mcp({
      scopes: ["openid", "offline_access", "mcp:read", "mcp:write", "mcp:admin"],
      clientRegistrationDefaultScopes: ["openid", "offline_access", "mcp:read", "mcp:write", "mcp:admin"],
      clientRegistrationAllowedScopes: ["mcp:read", "mcp:write", "mcp:admin"],
      loginPage: "/sign-in",
      consentPage: "/consent",
      resource: MCP_RESOURCE,
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: "infer",
      postLogin: {
        page: ORGANIZATION_SELECTION_PAGE,
        shouldRedirect: async (context) => {
          // Always ask which company this connection should represent. On the
          // signed OAuth continuation, require the selected org to be current.
          const isContinuation = (
            context as typeof context & { isContinuation?: boolean }
          ).isContinuation === true;
          if (!isContinuation) return true;
          const organizationId = context.session.activeOrganizationId;
          return typeof organizationId !== "string" ||
            !(await isOrganizationMember(context.user.id, organizationId));
        },
        consentReferenceId: async ({ user, session }) => {
          const organizationId = session.activeOrganizationId;
          if (typeof organizationId !== "string" || !(await isOrganizationMember(user.id, organizationId))) {
            throw new Error("Select an organization where you are a current member before authorizing MCP access.");
          }
          return organizationId;
        },
      },
      extensions: [
        {
          claims: {
            accessToken: async ({ referenceId }) =>
              referenceId ? { organizationId: referenceId } : {},
          },
        },
      ],
    }),
  ],
});
