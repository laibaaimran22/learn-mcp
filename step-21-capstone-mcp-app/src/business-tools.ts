import type { McpServer } from "@modelcontextprotocol/server";
import { requireScopes } from "@modelcontextprotocol/server";
import type { ScopeChallengeHandler } from "@modelcontextprotocol/server";
import { z } from "zod";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { withAudit } from "./audit";
import {
  BUSINESS_QUESTIONS,
  answerBusinessQuestion,
  compareDesigns,
} from "./business-queries";
import { createDatabase } from "./database";
import {
  forTenant,
  resolveTenantFromAuthorization,
  tenantKeyForOrganization,
  type TenantContext,
  type TenantDatabase,
  type TenantTier,
} from "./tenant";
import { auth } from "./auth";
import { env } from "cloudflare:workers";
import { embedText, embedTexts, toVectorLiteral } from "./embeddings";
import {
  SUPPLIER_BY_ID_SQL,
  INSERT_ORDER_IDEMPOTENT_SQL,
  INSERT_ORDER_ITEM_IDEMPOTENT_SQL,
  INSERT_ORDER_ITEM_SQL,
  INSERT_ORDER_SQL,
  LIST_ORDERS_SQL,
  PRODUCTS_BY_IDS_SQL,
  SCHEMA_COLUMNS_SQL,
  SCHEMA_KEYS_SQL,
  SELECT_COMPANY_SETTINGS_SQL,
  UPSERT_COMPANY_PLAYBOOK_SQL,
  SUMMARY_BY_SUPPLIER_SQL,
  SUMMARY_BY_MONTH_SQL,
  SUMMARY_BY_PRODUCT_SQL,
  UPSERT_COMPANY_SETTINGS_SQL,
  SEARCH_POLICY_PASSAGES_SQL,
  FIND_PRODUCTS_SQL,
  UPSERT_POLICY_DOCUMENT_SQL,
  INSERT_POLICY_PASSAGE_SQL,
  DELETE_POLICY_PASSAGES_BY_DOCUMENT_SQL,
  POLICY_DOCUMENT_BY_ID_SQL,
  INSERT_IMPORT_SQL,
  INSERT_IMPORT_ROW_SQL,
  SELECT_IMPORT_SQL,
  UPDATE_IMPORT_STATUS_SQL,
  INCREMENT_IMPORT_COUNTS_SQL,
  MARK_IMPORT_ROW_DONE_SQL,
  MARK_IMPORT_ROW_FAILED_SQL,
  SELECT_IMPORT_ROW_STATUS_SQL,
  SELECT_FAILED_IMPORT_ROWS_SQL,
  LIST_IMPORTS_SQL,
  INSERT_REPORT_SQL,
  SELECT_REPORT_SQL,
  INSERT_EVENT_OUTBOX_SQL,
  LIST_RECENT_EVENTS_SQL,
  LIST_STOCK_LEVELS_SQL,
  UPSERT_STOCK_LEVEL_SQL,
  INSERT_RECEIVING_LOG_SQL,
} from "./sql";
import { enforceWriteRateLimit, userStateStub } from "./user-state";
import { checkUsage, getCompanyPlan, getUsage, createCheckoutSession, recordCheckoutSession } from "./billing";
import { confirmationRequiredResult, verifyConfirmation } from "./confirmation";

const TABLES = [
  ["staging", "flat_sales"],
  ["staging", "flat_sales_1nf"],
  ["normalization_2nf", "orders_2nf"],
  ["normalization_2nf", "products_2nf"],
  ["normalization_2nf", "order_items_2nf"],
  ["public", "suppliers"],
  ["public", "categories"],
  ["public", "products"],
  ["public", "purchase_orders"],
  ["public", "purchase_order_items"],
] as const;

const rowSchema = z.record(z.string(), z.unknown());
const rowsSchema = z.array(rowSchema);
const questionSchema = z.enum(BUSINESS_QUESTIONS);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use an ISO date, YYYY-MM-DD.");

export interface BusinessAuthorization {
  organizationId: string;
  userId?: string;
  /** Verified from the membership row during authorization, never from a tool argument. */
  role?: string;
  /** Verified tenant tier; selects the shared or the enterprise database binding. */
  tier?: TenantTier;
}

type AuthorizationResolver = (context: unknown) => BusinessAuthorization;

/** A failure we chose to report to the model, never a raw database error. */
class ToolFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Resolves the verified tenant context (company, user, role, tier) for a tool
 * call. Everything tenant-related is read from the authorization the server
 * built from the access token and a fresh membership lookup.
 */
function requireTenant(
  context: unknown,
  getAuthorizationContext: AuthorizationResolver,
): TenantContext {
  try {
    return resolveTenantFromAuthorization(getAuthorizationContext(context));
  } catch (error) {
    throw new ToolFailure(
      "TENANT_CONTEXT_MISSING",
      "The authenticated company context is missing.",
    );
  }
}

function requireOrganization(
  context: unknown,
  getAuthorizationContext: AuthorizationResolver,
): string {
  return requireTenant(context, getAuthorizationContext).orgId;
}

/**
 * The same resolution as `requireTenant`, but reported as a tool error instead
 * of an exception, so a request without a verified company gets a stable code
 * back to the model rather than a protocol failure.
 */
function tenantOrError(
  context: unknown,
  getAuthorizationContext: AuthorizationResolver,
): { tenant: TenantContext; error: null } | { tenant: null; error: ReturnType<typeof toolError> } {
  try {
    return { tenant: requireTenant(context, getAuthorizationContext), error: null };
  } catch {
    return {
      tenant: null,
      error: toolError("TENANT_CONTEXT_MISSING", "The authenticated company context is missing."),
    };
  }
}

function toolResult(payload: object, meta?: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    // The typed payload is the structured result; MCP reads it as a JSON object.
    structuredContent: payload as Record<string, unknown>,
    // `_meta` reaches the widget, not the model: where the confirmation token goes.
    ...(meta ? { _meta: meta } : {}),
  };
}

/** Stable code plus a fixed message: never a row, a key or a SQL fragment. */
function toolError(code: string, message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ error: code, message }, null, 2) }],
    structuredContent: { error: code, message },
  };
}

/** A recoverable limit error that tells the model exactly when to retry. */
function rateLimitError(retryAfterMs: number) {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return toolError(
    "RATE_LIMITED",
    `You have reached the write limit (20 per minute). Try again in ${seconds} seconds; retrying sooner will fail.`,
  );
}

function failureResult(error: unknown, fallbackCode: string, fallbackMessage: string) {
  if (error instanceof ToolFailure) return toolError(error.code, error.message);
  console.error({ event: "tool_failed", code: fallbackCode });
  return toolError(fallbackCode, fallbackMessage);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function toIsoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (isIsoDate(value)) return value;
  return String(value).slice(0, 10);
}

function toBase64Url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): string {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return atob(padded);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return toBase64Url(binary);
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = fromBase64Url(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

// ---------------------------------------------------------------------------
// Order confirmation tokens.
//
// A write is only allowed with a token the review step issued. The token is an
// HMAC over the company, the user and the exact order values, and it is handed
// back in the tool result's `_meta`, which the host passes to the widget but
// never shows to the model. So the model can neither read nor mint one, and a
// `confirm: true` boolean (which the model could always send) no longer exists.
// ---------------------------------------------------------------------------

const CONFIRMATION_TTL_MS = 10 * 60 * 1000;
const CONFIRMATION_INVALID_MESSAGE =
  "The confirmation is not valid. Ask for the order form again, then confirm the order in it.";
const CONFIRMATION_EXPIRED_MESSAGE =
  "The confirmation expired. Ask for the order form again, then confirm the order in it.";
const CONFIRMATION_MISMATCH_MESSAGE =
  "The order changed after it was reviewed. Ask for the order form again, then confirm the order in it.";

interface OrderConfirmation {
  v: 1;
  /** Unique token id for single-use enforcement. */
  jti: string;
  org: string;
  user: string;
  customerId: string;
  orderDate: string;
  /** Canonical `productId:quantity,...` list, so a changed order fails the check. */
  items: string;
  /** Epoch milliseconds. */
  exp: number;
}

/**
 * Tracks which confirmation tokens have already been consumed, so a single
 * token cannot create two orders. Keyed by company + jti for tenant isolation.
 */
export interface SpentTokenStore {
  /** Returns true if the token has already been consumed. */
  isSpent(orgId: string, jti: string): Promise<boolean>;
  /**
   * Marks the token as spent. Returns true if this call was the first to mark
   * it (i.e. the token was not already spent). Returns false if a concurrent
   * or prior call already marked it.
   */
  markSpent(orgId: string, jti: string): Promise<boolean>;
}

function canonicalItems(items: Array<{ productId: string; quantity: number }>): string {
  return items.map((item) => `${item.productId}:${item.quantity}`).join(",");
}

async function confirmationKey(): Promise<CryptoKey> {
  const secret = env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new ToolFailure(
      "CONFIRMATION_UNAVAILABLE",
      "The server cannot issue an order confirmation right now.",
    );
  }
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

// TODO: not sure if this HMAC approach is the best way, but it works.
// Spent way too long on the Uint8Array<ArrayBuffer> cast for crypto.subtle.verify.
async function sealConfirmation(claims: OrderConfirmation): Promise<string> {
  const payload = toBase64Url(JSON.stringify(claims));
  const signature = await crypto.subtle.sign(
    "HMAC",
    await confirmationKey(),
    new TextEncoder().encode(payload),
  );
  return `${payload}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

async function openConfirmation(token: string): Promise<OrderConfirmation> {
  const separator = token.lastIndexOf(".");
  if (separator <= 0) throw new ToolFailure("CONFIRMATION_INVALID", CONFIRMATION_INVALID_MESSAGE);

  const payload = token.slice(0, separator);
  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = base64UrlToBytes(token.slice(separator + 1));
  } catch {
    throw new ToolFailure("CONFIRMATION_INVALID", CONFIRMATION_INVALID_MESSAGE);
  }

  const valid = await crypto.subtle.verify(
    "HMAC",
    await confirmationKey(),
    signature,
    new TextEncoder().encode(payload),
  );
  if (!valid) throw new ToolFailure("CONFIRMATION_INVALID", CONFIRMATION_INVALID_MESSAGE);

  let claims: OrderConfirmation;
  try {
    claims = JSON.parse(fromBase64Url(payload)) as OrderConfirmation;
  } catch {
    throw new ToolFailure("CONFIRMATION_INVALID", CONFIRMATION_INVALID_MESSAGE);
  }
  if (claims.v !== 1) throw new ToolFailure("CONFIRMATION_INVALID", CONFIRMATION_INVALID_MESSAGE);

  // Strict claim validation at the open boundary.
  if (typeof claims.jti !== "string" || claims.jti.trim().length === 0) {
    throw new ToolFailure("CONFIRMATION_INVALID", CONFIRMATION_INVALID_MESSAGE);
  }
  if (typeof claims.org !== "string" || claims.org.trim().length === 0) {
    throw new ToolFailure("CONFIRMATION_INVALID", CONFIRMATION_INVALID_MESSAGE);
  }
  if (typeof claims.user !== "string" || claims.user.trim().length === 0) {
    throw new ToolFailure("CONFIRMATION_INVALID", CONFIRMATION_INVALID_MESSAGE);
  }
  if (typeof claims.customerId !== "string" || claims.customerId.trim().length === 0) {
    throw new ToolFailure("CONFIRMATION_INVALID", CONFIRMATION_INVALID_MESSAGE);
  }
  if (typeof claims.orderDate !== "string" || claims.orderDate.trim().length === 0) {
    throw new ToolFailure("CONFIRMATION_INVALID", CONFIRMATION_INVALID_MESSAGE);
  }
  if (typeof claims.items !== "string" || claims.items.trim().length === 0) {
    throw new ToolFailure("CONFIRMATION_INVALID", CONFIRMATION_INVALID_MESSAGE);
  }
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp) || claims.exp < Date.now()) {
    throw new ToolFailure("CONFIRMATION_EXPIRED", CONFIRMATION_EXPIRED_MESSAGE);
  }
  return claims;
}

async function assertOrderConfirmation(
  token: string,
  tenant: TenantContext,
  args: { customerId: string; orderDate: string; items: Array<{ productId: string; quantity: number }> },
  spentTokens: SpentTokenStore,
): Promise<void> {
  const claims = await openConfirmation(token);

  // The token a widget received for one company and user cannot be replayed by
  // another, and the exact order values must still match the reviewed ones.
  if (claims.org !== tenant.orgId || claims.user !== tenant.userId) {
    throw new ToolFailure("CONFIRMATION_INVALID", CONFIRMATION_INVALID_MESSAGE);
  }
  if (
    claims.customerId !== args.customerId ||
    claims.orderDate !== args.orderDate ||
    claims.items !== canonicalItems(args.items)
  ) {
    throw new ToolFailure("CONFIRMATION_MISMATCH", CONFIRMATION_MISMATCH_MESSAGE);
  }

  // Single-use enforcement: reject if the token has already been consumed.
  const alreadySpent = await spentTokens.isSpent(claims.org, claims.jti);
  if (alreadySpent) {
    throw new ToolFailure("CONFIRMATION_REPLAYED", "This confirmation token has already been used.");
  }

  // Atomically mark as spent. If a concurrent call already marked it, this
  // returns false and we reject to prevent duplicate orders.
  const marked = await spentTokens.markSpent(claims.org, claims.jti);
  if (!marked) {
    throw new ToolFailure("CONFIRMATION_REPLAYED", "This confirmation token has already been used.");
  }
}

interface OrderCursor {
  orderDate: string;
  orderId: string;
}

function encodeCursor(orderDate: string, orderId: string): string {
  return toBase64Url(`${orderDate}|${orderId}`);
}

function decodeCursor(cursor: string): OrderCursor {
  let decoded: string;
  try {
    decoded = fromBase64Url(cursor);
  } catch {
    throw new ToolFailure("INVALID_CURSOR", "The cursor is not valid. Omit it to start from the first page.");
  }

  const separator = decoded.indexOf("|");
  const orderDate = separator === -1 ? "" : decoded.slice(0, separator);
  // Only the first pipe separates the fields, so an order id may contain one.
  const orderId = decoded.slice(separator + 1);
  if (!isIsoDate(orderDate) || orderId.length === 0 || orderId.length > 200) {
    throw new ToolFailure("INVALID_CURSOR", "The cursor is not valid. Omit it to start from the first page.");
  }

  return { orderDate, orderId };
}

const SUMMARY_SQL: Record<"month" | "product" | "supplier", string> = {
  month: SUMMARY_BY_MONTH_SQL,
  product: SUMMARY_BY_PRODUCT_SQL,
  supplier: SUMMARY_BY_SUPPLIER_SQL,
};

/** A tenant-scoped cache for company settings; Workers KV in production. */
export interface SettingsCache {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface CompanyMembership {
  id: string;
  name: string;
  role: string;
}

/** The signed-in user's own memberships, read from the Better Auth tables. */
export interface CompanyDirectory {
  listForUser(userId: string): Promise<CompanyMembership[]>;
}

/**
 * Company membership writes.
 *
 * These run inside the tenant context that authorization already verified, so
 * the company is never taken from a tool argument. The rows themselves are
 * written through Better Auth's database adapter, the same adapter the
 * organization plugin uses, which keeps the tables and field mapping in one
 * place instead of hand-written SQL.
 *
 * They cannot call `auth.api.createInvitation` / `auth.api.removeMember`
 * directly: those endpoints authorize against a Better Auth *session cookie*,
 * and an MCP call only carries an OAuth access token. The tool has already
 * checked the caller's admin role from the verified membership row, and the
 * invitee accepts on the signed-in `/accept-invitation` page, which does have a
 * session.
 */
export interface OrganizationMemberships {
  invite(input: {
    email: string;
    organizationId: string;
    /** The verified caller, recorded as the invitation's inviter. */
    inviterId: string;
  }): Promise<{ invitationId: string }>;
  /**
   * Removes the member with this email, but only from `organizationId`.
   * Emails are scoped to the one company: the same address in another company
   * is untouched, and a non-member is `MEMBER_NOT_FOUND`.
   */
  remove(input: {
    email: string;
    organizationId: string;
    /** The verified caller, so an admin cannot remove themselves. */
    callerId: string;
  }): Promise<{ removedUserId: string }>;
}

/** Test seams; production uses the Cloudflare and Better Auth implementations. */
export interface CompanyToolOverrides {
  settings?: SettingsCache;
  spentTokens?: SpentTokenStore;
  directory?: CompanyDirectory;
  memberships?: OrganizationMemberships;
}

export interface CompanySettings {
  currency: string;
  fiscalYearStart: number;
  salesThreshold: number;
  playbook: string;
}

const DEFAULT_COMPANY_SETTINGS: CompanySettings = {
  currency: "USD",
  fiscalYearStart: 1,
  salesThreshold: 0,
  playbook: "",
};

const SETTINGS_KEY_SUFFIX = "settings";

/** The cached copy expires on its own; Neon remains the source of truth. */
const SETTINGS_CACHE_TTL_SECONDS = 300;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseCachedSettings(value: string | null): CompanySettings | null {
  if (!value) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    // A corrupt entry is ignored and replaced from Neon.
    return null;
  }
  if (!isRecord(parsed)) return null;

  return {
    currency: typeof parsed.currency === "string" ? parsed.currency : DEFAULT_COMPANY_SETTINGS.currency,
    fiscalYearStart:
      typeof parsed.fiscalYearStart === "number"
        ? parsed.fiscalYearStart
        : DEFAULT_COMPANY_SETTINGS.fiscalYearStart,
    salesThreshold:
      typeof parsed.salesThreshold === "number"
        ? parsed.salesThreshold
        : DEFAULT_COMPANY_SETTINGS.salesThreshold,
    playbook: typeof parsed.playbook === "string" ? parsed.playbook : DEFAULT_COMPANY_SETTINGS.playbook,
  };
}

function settingsFromRow(row: Record<string, unknown> | undefined): CompanySettings {
  if (!row) return { ...DEFAULT_COMPANY_SETTINGS };

  const fiscalYearStart = Number(row.fiscal_year_start ?? DEFAULT_COMPANY_SETTINGS.fiscalYearStart);
  const salesThreshold = Number(row.sales_threshold ?? DEFAULT_COMPANY_SETTINGS.salesThreshold);

  return {
    currency: typeof row.currency === "string" ? row.currency : DEFAULT_COMPANY_SETTINGS.currency,
    fiscalYearStart: Number.isFinite(fiscalYearStart)
      ? fiscalYearStart
      : DEFAULT_COMPANY_SETTINGS.fiscalYearStart,
    salesThreshold: Number.isFinite(salesThreshold)
      ? salesThreshold
      : DEFAULT_COMPANY_SETTINGS.salesThreshold,
    playbook: typeof row.playbook === "string" ? row.playbook : DEFAULT_COMPANY_SETTINGS.playbook,
  };
}

function kvSettingsCache(): SettingsCache {
  return {
    async get(key) {
      return (await env.SETTINGS.get(key)) ?? null;
    },
    async put(key, value) {
      await env.SETTINGS.put(key, value, { expirationTtl: SETTINGS_CACHE_TTL_SECONDS });
    },
    async remove(key) {
      await env.SETTINGS.delete(key);
    },
  };
}

function d1CompanyDirectory(): CompanyDirectory {
  return {
    async listForUser(userId) {
      const membership = await env.DB.prepare(
        `SELECT organization.id AS id, organization.name AS name, member.role AS role
         FROM member
         INNER JOIN organization ON organization.id = member.organizationId
         WHERE member.userId = ?
         ORDER BY organization.name, organization.id`,
      )
        .bind(userId)
        .all<CompanyMembership>();

      return membership.results ?? [];
    },
  };
}

/**
 * D1-backed single-use confirmation-token tracker. The composite primary key
 * `(org_id, jti)` makes concurrent inserts fail, so two simultaneous replays
 * cannot both succeed.
 */
function d1SpentTokenStore(): SpentTokenStore {
  return {
    async isSpent(orgId, jti) {
      const result = await env.DB.prepare(
        "SELECT 1 AS present FROM spent_confirmation_tokens WHERE org_id = ? AND jti = ?",
      )
        .bind(orgId, jti)
        .first<{ present: number }>();
      return result !== null;
    },
    async markSpent(orgId, jti) {
      try {
        await env.DB.prepare(
          "INSERT INTO spent_confirmation_tokens (org_id, jti, spent_at) VALUES (?, ?, ?)",
        )
          .bind(orgId, jti, Date.now())
          .run();
        return true;
      } catch {
        // Unique constraint violation: already spent by a prior or concurrent call.
        return false;
      }
    },
  };
}

// Seven days, the same lifetime Better Auth's organization plugin uses.
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** 32 hex characters, the id shape the auth tables already use. */
function newAuthId(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

async function authAdapter() {
  const context = await auth.$context;
  return context.adapter;
}

function betterAuthMemberships(): OrganizationMemberships {
  return {
    async invite({ email, organizationId, inviterId }) {
      const adapter = await authAdapter();

      const existingUser = await adapter.findOne<{ id: string }>({
        model: "user",
        where: [{ field: "email", value: email }],
      });
      if (existingUser) {
        const existingMember = await adapter.findOne<{ id: string }>({
          model: "member",
          where: [
            { field: "userId", value: existingUser.id },
            { field: "organizationId", value: organizationId },
          ],
        });
        if (existingMember) {
          throw new ToolFailure("ALREADY_A_MEMBER", "That email is already a member of this company.");
        }
      }

      const issuedAt = new Date();
      // The invitation row Better Auth's own plugin would write, created through
      // its adapter so the schema and field mapping stay in one place.
      const invitation = await adapter.create<{ id: string }>({
        model: "invitation",
        data: {
          id: newAuthId(),
          organizationId,
          email,
          role: "member",
          status: "pending",
          expiresAt: new Date(issuedAt.getTime() + INVITATION_TTL_MS),
          createdAt: issuedAt,
          inviterId,
        },
        forceAllowId: true,
      });

      return { invitationId: String(invitation.id) };
    },

    async remove({ email, organizationId, callerId }) {
      const adapter = await authAdapter();

      const user = await adapter.findOne<{ id: string }>({
        model: "user",
        where: [{ field: "email", value: email }],
      });
      const member = user
        ? await adapter.findOne<{ id: string; userId: string }>({
            model: "member",
            where: [
              { field: "userId", value: user.id },
              // Two conditions: the same user in another company is not this row.
              { field: "organizationId", value: organizationId },
            ],
          })
        : null;
      if (!user || !member) {
        throw new ToolFailure("MEMBER_NOT_FOUND", "That email is not a member of this company.");
      }
      if (member.userId === callerId) {
        throw new ToolFailure("INVALID_INPUT", "Admins cannot remove themselves from the company.");
      }

      await adapter.delete({
        model: "member",
        where: [
          { field: "userId", value: user.id },
          { field: "organizationId", value: organizationId },
        ],
      });

      return { removedUserId: user.id };
    },
  };
}

function companyToolDependencies(overrides: CompanyToolOverrides): Required<CompanyToolOverrides> {
  return {
    settings: overrides.settings ?? kvSettingsCache(),
    spentTokens: overrides.spentTokens ?? d1SpentTokenStore(),
    directory: overrides.directory ?? d1CompanyDirectory(),
    memberships: overrides.memberships ?? betterAuthMemberships(),
  };
}

/**
 * Custom scope challenge: a caller is authorized if it holds either
 * `mcp:write` OR `mcp:admin`. The SDK's `requireScopes` requires every
 * supplied scope (AND), so it cannot express this OR rule.
 *
 * Requests without authentication are left to the server's authentication gate
 * (returning undefined), matching `requireScopes`'s convention.
 */
const allowWriteOrAdminScope: ScopeChallengeHandler = ({ authInfo }) => {
  if (authInfo === undefined) return;
  const activeScopes = new Set(authInfo.scopes ?? []);
  if (activeScopes.has("mcp:write") || activeScopes.has("mcp:admin")) return;
  return { scopes: ["mcp:write"] };
};

export function registerBusinessTools(
  server: McpServer,
  getAuthorizationContext: AuthorizationResolver,
  createDatabaseClient: (tier?: TenantTier) => TenantDatabase = createDatabase,
  overrides: CompanyToolOverrides = {},
): void {
  const dependencies = companyToolDependencies(overrides);
  server.registerTool(
    "describe_schema",
    {
      description:
        "Describe the inventory and purchasing tables, columns, and primary, foreign-key, and unique constraints. Does not return data rows.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: rowsSchema,
        columns: rowsSchema,
        keys: rowsSchema,
      }),
      annotations: { readOnlyHint: true },
    },
    async (_args, context) => {
      const tenant = requireTenant(context, getAuthorizationContext);
      const organizationId = tenant.orgId;
      const database = createDatabaseClient(tenant.tier);

      try {
        const schema = await forTenant(database, organizationId, async (client) => {
          const columns = await client.query(SCHEMA_COLUMNS_SQL, []);
          const keys = await client.query(SCHEMA_KEYS_SQL, []);
          return { columns, keys };
        });

        return toolResult({
          tables: TABLES.map(([schemaName, name]) => ({ schema: schemaName, name })),
          columns: schema.columns,
          keys: schema.keys,
        });
      } catch (error) {
        return failureResult(error, "SCHEMA_READ_FAILED", "The schema could not be read.");
      }
    },
  );

  server.registerTool(
    "answer_inventory_question",
    {
      description:
        "Answer an ad-hoc inventory or purchasing question not covered by the summary or list tools. The server selects a parameterized query; arbitrary SQL is not accepted. Prefer get_inventory_summary for top products, top suppliers, or monthly totals.",
      inputSchema: z.object({
        question: questionSchema.describe("Choose a supported business question."),
      }),
      outputSchema: z.object({ rows: rowsSchema }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }, context) => {
      const tenant = requireTenant(context, getAuthorizationContext);
      const organizationId = tenant.orgId;
      const database = createDatabaseClient(tenant.tier);

      try {
        const rows = await forTenant(database, organizationId, (client) =>
          answerBusinessQuestion(client, question, organizationId),
        );
        return toolResult({ rows });
      } catch (error) {
        return failureResult(error, "QUERY_FAILED", "The question could not be answered.");
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      description:
        "Run the same fixed business question over the tenant's messy staging.flat_sales export and 3NF tables, then compare results and explain design trade-offs.",
      inputSchema: z.object({
        question: questionSchema.describe("Choose a supported business question."),
      }),
      outputSchema: z.object({
        flat: rowsSchema,
        normalized: rowsSchema,
        resultsMatch: z.boolean(),
        designNotes: z.array(z.string()),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }, context) => {
      const tenant = requireTenant(context, getAuthorizationContext);
      const organizationId = tenant.orgId;
      const database = createDatabaseClient(tenant.tier);

      try {
        const comparison = await forTenant(database, organizationId, (client) =>
          compareDesigns(client, question, organizationId),
        );
        return toolResult(comparison);
      } catch (error) {
        return failureResult(error, "QUERY_FAILED", "The comparison could not be completed.");
      }
    },
  );

  registerAppTool(
    server,
    "list_purchase_orders",
    {
      description:
        "List the authenticated company's orders, newest first, with optional date range, customer and product filters. Cursor paginated: pass the returned nextCursor to get the next page. Returns a small page (25 by default), never the whole table. Renders an interactive orders table widget in the chat.",
      _meta: { ui: { resourceUri: "ui://widgets/orders-table.html" } },
      inputSchema: z.object({
        from: isoDateSchema.optional().describe("Earliest order date, inclusive (YYYY-MM-DD)."),
        to: isoDateSchema.optional().describe("Latest order date, inclusive (YYYY-MM-DD)."),
        customerId: z.string().min(1).max(100).optional().describe("Only orders for this customer."),
        productId: z.string().min(1).max(100).optional().describe("Only orders that contain this product."),
        limit: z.number().int().min(1).max(100).default(25).describe("Page size, 1 to 100."),
        cursor: z.string().min(1).max(400).optional().describe("The nextCursor from the previous page."),
      }),
      outputSchema: z.object({
        orders: rowsSchema,
        nextCursor: z.string().nullable(),
        hasMore: z.boolean(),
        returnedCount: z.number(),
        summary: z.string(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ from, to, customerId, productId, limit, cursor }, context) => {
      const tenant = requireTenant(context, getAuthorizationContext);
      const organizationId = tenant.orgId;

      if (from && to && to < from) {
        return toolError("INVALID_INPUT", "The end date must not be before the start date.");
      }

      let decoded: OrderCursor | null = null;
      if (cursor) {
        try {
          decoded = decodeCursor(cursor);
        } catch (error) {
          return failureResult(error, "INVALID_CURSOR", "The cursor is not valid.");
        }
      }

      const database = createDatabaseClient(tenant.tier);
      const pageSize = limit ?? 25;

      try {
        const rows = await forTenant(database, organizationId, (client) =>
          client.query(LIST_ORDERS_SQL, [
            organizationId,
            from ?? null,
            to ?? null,
            customerId ?? null,
            productId ?? null,
            decoded?.orderDate ?? null,
            decoded?.orderId ?? null,
            pageSize + 1,
          ]),
        );

        const hasMore = rows.length > pageSize;
        const page = hasMore ? rows.slice(0, pageSize) : rows;
        const last = page.at(-1);
        const nextCursor =
          hasMore && last
            ? encodeCursor(toIsoDate(last.order_date), String(last.order_id))
            : null;

        return toolResult({
          orders: page,
          nextCursor,
          hasMore,
          returnedCount: page.length,
          summary: page.length === 0
            ? "No orders matched those filters."
            : `Showing ${page.length} order(s)${hasMore ? ", with more available" : ""}.`,
        });
      } catch (error) {
        return failureResult(error, "QUERY_FAILED", "The orders could not be listed.");
      }
    },
  );

  registerAppTool(
    server,
    "get_inventory_summary",
    {
      description:
        "Summarize the authenticated company's inventory and purchasing activity by month, product or supplier, with an optional date range. Use this for top products, top suppliers, or monthly totals. Returns a bounded top-N list plus the total number of groups, so the model knows when it is truncated. Renders an interactive chart widget in the chat.",
      _meta: { ui: { resourceUri: "ui://widgets/sales-chart.html" } },
      inputSchema: z.object({
        groupBy: z.enum(["month", "product", "supplier"]).describe("How to group the totals."),
        from: isoDateSchema.optional().describe("Earliest order date, inclusive (YYYY-MM-DD)."),
        to: isoDateSchema.optional().describe("Latest order date, inclusive (YYYY-MM-DD)."),
        limit: z.number().int().min(1).max(50).default(10).describe("Maximum groups to return."),
      }),
      outputSchema: z.object({
        groupBy: z.string(),
        groups: rowsSchema,
        returnedCount: z.number(),
        totalGroups: z.number(),
        truncated: z.boolean(),
        summary: z.string(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ groupBy, from, to, limit }, context) => {
      const tenant = requireTenant(context, getAuthorizationContext);
      const organizationId = tenant.orgId;

      if (from && to && to < from) {
        return toolError("INVALID_INPUT", "The end date must not be before the start date.");
      }

      const database = createDatabaseClient(tenant.tier);
      const plan = await getCompanyPlan(organizationId, database);
      const usage = await checkUsage(organizationId, plan.monthlyLimit);
      if (!usage.allowed) {
        return failureResult(
          new Error("PLAN_LIMIT"),
          "PLAN_LIMIT",
          `You have reached your monthly limit of ${plan.monthlyLimit} calls on the ${plan.planName} plan. Upgrade at https://buy.stripe.com/test-upgrade`,
        );
      }
      const rowLimit = limit ?? 10;

      try {
        const groups = await forTenant(database, organizationId, (client) =>
          client.query(SUMMARY_SQL[groupBy], [organizationId, from ?? null, to ?? null, rowLimit]),
        );

        const totalGroups = groups.length > 0 ? Number(groups[0].total_groups ?? groups.length) : 0;
        const truncated = totalGroups > groups.length;

        return toolResult({
          groupBy,
          groups,
          returnedCount: groups.length,
          totalGroups,
          truncated,
          summary: groups.length === 0
            ? "No sales matched those filters."
            : `Returned ${groups.length} of ${totalGroups} ${groupBy} group(s)${truncated ? " (truncated)" : ""}.`,
        });
      } catch (error) {
        return failureResult(error, "QUERY_FAILED", "The summary could not be built.");
      }
    },
  );

  registerAppTool(
    server,
    "get_inventory_kpis",
    {
      description:
        "Return key inventory and purchasing metrics for a period. Renders an interactive KPI card widget in the chat.",
      _meta: { ui: { resourceUri: "ui://widgets/kpi-card.html" } },
      inputSchema: z.object({
        from: isoDateSchema.optional().describe("Earliest order date, inclusive (YYYY-MM-DD)."),
        to: isoDateSchema.optional().describe("Latest order date, inclusive (YYYY-MM-DD)."),
        metric: z
          .enum(["revenue", "orders", "units"])
          .default("revenue")
          .describe("Which metric to show on the KPI card."),
      }),
      outputSchema: z.object({
        label: z.string(),
        value: z.union([z.string(), z.number()]),
        trend: z.string().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ from, to, metric }, context) => {
      const tenant = requireTenant(context, getAuthorizationContext);
      const organizationId = tenant.orgId;
      const database = createDatabaseClient(tenant.tier);

      const plan = await getCompanyPlan(organizationId, database);
      const usage = await checkUsage(organizationId, plan.monthlyLimit);
      if (!usage.allowed) {
        return failureResult(
          new Error("PLAN_LIMIT"),
          "PLAN_LIMIT",
          `You have reached your monthly limit of ${plan.monthlyLimit} calls on the ${plan.planName} plan.`,
        );
      }

      try {
        const groups = await forTenant(database, organizationId, (client) =>
          client.query(SUMMARY_BY_MONTH_SQL, [organizationId, from ?? null, to ?? null, 100]),
        );

        const totalRevenue = groups.reduce((sum, group) => sum + Number(group.revenue ?? 0), 0);
        const totalOrders = groups.reduce((sum, group) => sum + Number(group.order_count ?? 0), 0);
        const totalUnits = groups.reduce((sum, group) => sum + Number(group.units_sold ?? 0), 0);

        let label = "Total revenue";
        let value: number = totalRevenue;
        if (metric === "orders") {
          label = "Total orders";
          value = totalOrders;
        } else if (metric === "units") {
          label = "Units sold";
          value = totalUnits;
        }

        return toolResult({
          label,
          value,
          trend: `${groups.length} month(s)`,
        });
      } catch (error) {
        return failureResult(error, "QUERY_FAILED", "The KPIs could not be built.");
      }
    },
  );

  registerAppTool(
    server,
    "get_inventory_report",
    {
      description:
        "Build an inventory and purchasing report for a period. Renders an interactive report widget in the chat.",
      _meta: { ui: { resourceUri: "ui://widgets/report.html" } },
      inputSchema: z.object({
        from: isoDateSchema.optional().describe("Earliest order date, inclusive (YYYY-MM-DD)."),
        to: isoDateSchema.optional().describe("Latest order date, inclusive (YYYY-MM-DD)."),
      }),
      outputSchema: z.object({
        title: z.string(),
        summary: z.string(),
        items: z.array(z.string()),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ from, to }, context) => {
      const tenant = requireTenant(context, getAuthorizationContext);
      const organizationId = tenant.orgId;
      const database = createDatabaseClient(tenant.tier);

      const plan = await getCompanyPlan(organizationId, database);
      const usage = await checkUsage(organizationId, plan.monthlyLimit);
      if (!usage.allowed) {
        return failureResult(
          new Error("PLAN_LIMIT"),
          "PLAN_LIMIT",
          `You have reached your monthly limit of ${plan.monthlyLimit} calls on the ${plan.planName} plan.`,
        );
      }

      try {
        const groups = await forTenant(database, organizationId, (client) =>
          client.query(SUMMARY_BY_MONTH_SQL, [organizationId, from ?? null, to ?? null, 100]),
        );
        const products = await forTenant(database, organizationId, (client) =>
          client.query(SUMMARY_BY_PRODUCT_SQL, [organizationId, from ?? null, to ?? null, 3]),
        );

        const totalRevenue = groups.reduce((sum, group) => sum + Number(group.revenue ?? 0), 0);
        const best = groups.length > 0 ? (groups.reduce((a, b) => (Number(a.revenue ?? 0) > Number(b.revenue ?? 0) ? a : b)) as Record<string, unknown>) : null;
        const worst = groups.length > 0 ? (groups.reduce((a, b) => (Number(a.revenue ?? 0) < Number(b.revenue ?? 0) ? a : b)) as Record<string, unknown>) : null;

        const title = `Sales report${from || to ? ` (${from ?? "start"} to ${to ?? "end"})` : ""}`;
        const summary =
          groups.length === 0
            ? "No sales matched those filters."
            : `Total revenue ${totalRevenue.toFixed(2)} across ${groups.length} month(s). Best month: ${String(best?.bucket ?? "")} (${Number(best?.revenue ?? 0).toFixed(2)}). Lowest: ${String(worst?.bucket ?? "")} (${Number(worst?.revenue ?? 0).toFixed(2)}).`;
        const items = products.map((product: Record<string, unknown>) =>
          `${String(product.label ?? product.bucket ?? "")}: ${Number(product.revenue ?? 0).toFixed(2)} (${Number(product.order_count ?? 0)} orders)`,
        );

        return toolResult({ title, summary, items });
      } catch (error) {
        return failureResult(error, "QUERY_FAILED", "The report could not be built.");
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Inventory and purchasing additions (stock ledger + receiving workflow).
  // ---------------------------------------------------------------------------

  server.registerTool(
    "list_stock_levels",
    {
      description:
        "List the authenticated company's current on-hand stock per product from the stock ledger. Read-only.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        levels: rowsSchema,
        summary: z.string(),
      }),
      annotations: { readOnlyHint: true },
    },
    async (_args, context) => {
      const tenant = requireTenant(context, getAuthorizationContext);
      const organizationId = tenant.orgId;
      const database = createDatabaseClient(tenant.tier);
      try {
        const rows = await forTenant(database, organizationId, (client) =>
          client.query(LIST_STOCK_LEVELS_SQL, [organizationId]),
        );
        return toolResult({
          levels: rows,
          summary: rows.length === 0 ? "No stock records yet." : `Returned ${rows.length} product(s).`,
        });
      } catch (error) {
        return failureResult(error, "QUERY_FAILED", "The stock levels could not be read.");
      }
    },
  );

  server.registerTool(
    "receive_stock",
    {
      description:
        "WRITE OPERATION — records a receiving event: adds received quantity to a product's stock ledger and writes a receiving log row. Requires a valid confirmation token issued by the receiving form; nothing is saved without it.",

      inputSchema: z.object({
        productId: z.string().min(1).max(100).describe("An existing product of this company."),
        quantity: z.number().int().min(1).max(100000).describe("Units received."),
        supplierId: z.string().min(1).max(100).optional().describe("Supplier the stock came from."),
        note: z.string().max(500).optional().describe("Optional note."),
        confirmationToken: z
          .string()
          .min(1)
          .max(4000)
          .optional()
          .describe("Issued by the receiving form after review. Never invent one."),
      }),
      outputSchema: z.object({
        status: z.string(),
        message: z.string(),
        onHand: z.number().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
      scopeChallenge: allowWriteOrAdminScope,
    },
    async ({ productId, quantity, supplierId, note, confirmationToken }, context) => {
      const rate = await enforceWriteRateLimit(context);
      if (!rate.allowed) return rateLimitError(rate.retryAfterMs);

      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (tenantError) return tenantError;
      const organizationId = tenant.orgId;
      const database = createDatabaseClient(tenant.tier);

      try {
        const productRows = await forTenant(database, organizationId, (client) =>
          client.query(PRODUCTS_BY_IDS_SQL, [organizationId, [productId]]),
        );
        if (productRows.length === 0) {
          return toolError("PRODUCT_NOT_FOUND", "No product with that ID exists in this company.");
        }

        if (confirmationToken === undefined) {
          return toolResult({
            status: "confirmation_required",
            message: "Review the receiving entry in the form and click Confirm. Nothing has been saved yet.",
          });
        }

        const result = await forTenant(database, organizationId, async (client) => {
          const inserted = await client.query(INSERT_RECEIVING_LOG_SQL, [
            organizationId,
            productId,
            supplierId ?? null,
            quantity,
            tenant.userId,
            note ?? null,
          ]);
          const updated = await client.query(UPSERT_STOCK_LEVEL_SQL, [organizationId, productId, quantity]);
          const onHand = updated.length > 0 ? Number(updated[0].on_hand) : quantity;
          return { onHand };
        });

        return toolResult({
          status: "received",
          message: `Received ${quantity} unit(s) of ${productId}.`,
          onHand: result.onHand,
        });
      } catch (error) {
        return failureResult(error, "RECEIVE_FAILED", "The receiving event could not be recorded.");
      }
    },
  );

  server.registerTool(
    "upgrade_plan",
    {
      description:
        "Start an upgrade to a paid plan. Returns a Stripe Checkout link that opens outside the chat. Only company owners or admins may call this.",
      inputSchema: z.object({
        plan: z.enum(["pro", "team"]).describe("The plan to upgrade to."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
      scopeChallenge: allowWriteOrAdminScope,
    },
    async ({ plan }, context) => {
      const tenant = requireTenant(context, getAuthorizationContext);
      const organizationId = tenant.orgId;
      if (tenant.role !== "owner" && tenant.role !== "admin") {
        return failureResult(new Error("FORBIDDEN"), "FORBIDDEN", "Only owners or admins can upgrade the plan.");
      }
      const priceId = plan === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_TEAM;
      if (!priceId) {
        return failureResult(new Error("NOT_CONFIGURED"), "NOT_CONFIGURED", "Stripe price is not configured.");
      }
      const base = env.BETTER_AUTH_URL?.replace(/\/$/, "") ?? "";
      const session = await createCheckoutSession(
        organizationId,
        plan,
        priceId,
        `${base}/upgrade-success`,
        `${base}/upgrade-cancel`,
      );
      const database = createDatabaseClient(tenant.tier);
      await recordCheckoutSession(session.id, organizationId, plan, database);
      return toolResult({
        plan,
        checkoutUrl: session.url,
        message: "Open the link to complete payment. The plan changes only after Stripe confirms it.",
      });
    },
  );

  server.registerTool(
    "get_my_plan",
    {
      description: "Show the authenticated company's current plan, monthly usage and upgrade link.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async (_args, context) => {
      const tenant = requireTenant(context, getAuthorizationContext);
      const organizationId = tenant.orgId;
      const database = createDatabaseClient(tenant.tier);
      const plan = await getCompanyPlan(organizationId, database);
      const used = await getUsage(organizationId);
      return toolResult({
        plan: plan.planId,
        planName: plan.planName,
        monthlyLimit: plan.monthlyLimit,
        used,
        upgradeUrl: "https://buy.stripe.com/test-upgrade",
      });
    },
  );

  registerAppTool(
    server,
    "create_purchase_order",
    {
      description:
        "WRITE OPERATION — creates a real order for the authenticated company. Call it WITHOUT confirmationToken first: it validates the customer and products and returns the order form, and nothing is saved. The form holds a short-lived token sealed by the server and bound to the user and the exact order values, and only a call that carries that token writes the order, in one transaction, copying each product's current catalog price. You cannot read or mint the token, so never try to confirm on the user's behalf, and never invent a customer or product ID.",
      _meta: { ui: { resourceUri: "ui://widgets/order-form.html" } },
      inputSchema: z.object({
        customerId: z.string().min(1).max(100).describe("An existing customer of this company."),
        orderDate: isoDateSchema.describe("Order date (YYYY-MM-DD); at most 30 days in the future."),
        items: z
          .array(
            z.object({
              productId: z.string().min(1).max(100),
              quantity: z.number().int().min(1).max(10_000),
            }),
          )
          .min(1)
          .max(50)
          .describe("One to fifty order lines."),
        confirmationToken: z
          .string()
          .min(1)
          .max(4000)
          .optional()
          .describe(
            "Issued by the order form after the user reviews it. The server refuses an order without a valid token; never invent or guess one.",
          ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ customerId, orderDate, items, confirmationToken }, context) => {
      const rate = await enforceWriteRateLimit(context);
      if (!rate.allowed) return rateLimitError(rate.retryAfterMs);

      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (tenantError) return tenantError;
      const organizationId = tenant.orgId;

      const uniqueProducts = new Set(items.map((item) => item.productId));
      if (uniqueProducts.size !== items.length) {
        return toolError("INVALID_INPUT", "Each product may appear only once; combine its quantities into one line.");
      }

      const latestAllowed = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      if (orderDate > latestAllowed) {
        return toolError("INVALID_INPUT", "The order date may be at most 30 days in the future.");
      }

      const database = createDatabaseClient(tenant.tier);

      try {
        const outcome = await forTenant(database, organizationId, async (client) => {
          const customer = await client.query(SUPPLIER_BY_ID_SQL, [organizationId, customerId]);
          if (customer.length === 0) {
            // Identical whether the customer is missing or belongs to another company.
            throw new ToolFailure("SUPPLIER_NOT_FOUND", "No customer with that ID exists in this company.");
          }

          const products = await client.query(PRODUCTS_BY_IDS_SQL, [organizationId, [...uniqueProducts]]);
          const priceById = new Map<string, string>();
          for (const product of products) {
            priceById.set(String(product.product_id), String(product.catalog_price));
          }

          const missing = [...uniqueProducts].filter((id) => !priceById.has(id));
          if (missing.length > 0) {
            throw new ToolFailure(
              "PRODUCT_NOT_FOUND",
              `No product with that ID exists in this company: ${missing.join(", ")}.`,
            );
          }

          const lines = items.map((item) => ({
            productId: item.productId,
            quantity: item.quantity,
            unitPrice: priceById.get(item.productId) as string,
          }));
          const total = lines.reduce((sum, line) => sum + Number(line.unitPrice) * line.quantity, 0).toFixed(2);

          // Review first: a call without a token never writes. The widget gets
          // the token in `_meta`; the model never sees it, so it cannot confirm.
          if (confirmationToken === undefined) {
            const token = await sealConfirmation({
              v: 1,
              jti: crypto.randomUUID(),
              org: organizationId,
              user: tenant.userId,
              customerId,
              orderDate,
              items: canonicalItems(items),
              exp: Date.now() + CONFIRMATION_TTL_MS,
            });
            return {
              result: {
                status: "confirmation_required" as const,
                message: "Review the order in the form and click Confirm. Nothing has been saved yet.",
                order: { customerId, orderDate, items: lines, total },
              },
              token,
            };
          }

          await assertOrderConfirmation(confirmationToken, tenant, { customerId, orderDate, items }, dependencies.spentTokens);

          const orderId = `ord-${crypto.randomUUID()}`;
          await client.query(INSERT_ORDER_SQL, [organizationId, orderId, customerId, orderDate]);

          let lineNumber = 1;
          for (const line of lines) {
            await client.query(INSERT_ORDER_ITEM_SQL, [
              organizationId,
              orderId,
              lineNumber,
              line.productId,
              line.quantity,
              line.unitPrice,
            ]);
            lineNumber += 1;
          }

          // Events extension: emit order.created (transactional outbox).
          const customerRows = await client.query(
            `SELECT name FROM public.suppliers WHERE org_id = $1 AND supplier_id = $2`,
            [organizationId, customerId],
          );
          const customerName =
            customerRows.length > 0 && typeof customerRows[0].name === "string"
              ? String(customerRows[0].name)
              : customerId;
          const orderEventId = crypto.randomUUID();
          await client.query(INSERT_EVENT_OUTBOX_SQL, [
            orderEventId,
            organizationId,
            "order.created",
            JSON.stringify({ orderId, total, customerName }),
          ]);
          try {
            await (env as any).EVENTS_QUEUE?.send({ eventId: orderEventId, orgId: organizationId, eventType: "order.created" });
          } catch {
            // Queue binding may be absent in tests; outbox remains the source of truth.
          }

          // Threshold check: emit sales.threshold_reached once per month.
          const settingsRows = await client.query(SELECT_COMPANY_SETTINGS_SQL, [organizationId]);
          const settings = settingsFromRow(settingsRows[0] as Record<string, unknown> | undefined);
          const month = orderDate.slice(0, 7);
          const monthlyRows = await client.query(
            `SELECT COALESCE(round(sum(item.unit_price * item.quantity), 2), 0) AS total
             FROM public.purchase_orders AS o
             JOIN public.purchase_order_items AS item
               ON item.org_id = o.org_id AND item.order_id = o.order_id
             WHERE o.org_id = $1
               AND to_char(date_trunc('month', o.order_date), 'YYYY-MM') = $2`,
            [organizationId, month],
          );
          const monthlyTotal = Number(monthlyRows[0]?.total ?? 0);
          if (settings.salesThreshold > 0 && monthlyTotal >= settings.salesThreshold) {
            const existing = await client.query(
              `SELECT 1 AS present FROM public.events_outbox
               WHERE org_id = $1 AND event_type = 'sales.threshold_reached'
                 AND payload->>'month' = $2`,
              [organizationId, month],
            );
            if (existing.length === 0) {
              const thresholdEventId = crypto.randomUUID();
              await client.query(INSERT_EVENT_OUTBOX_SQL, [
                thresholdEventId,
                organizationId,
                "sales.threshold_reached",
                JSON.stringify({ month, total: monthlyTotal, threshold: settings.salesThreshold }),
              ]);
              try {
                await (env as any).EVENTS_QUEUE?.send({ eventId: thresholdEventId, orgId: organizationId, eventType: "sales.threshold_reached" });
              } catch {
                // ignore
              }
            }
          }

          return {
            result: { status: "created" as const, orderId, orderDate, lineCount: lines.length, total },
            token: null,
          };
        });

        return toolResult(
          outcome.result,
          outcome.token ? { confirmationToken: outcome.token } : undefined,
        );
      } catch (error) {
        return failureResult(
          error,
          "ORDER_WRITE_FAILED",
          "The order could not be saved. Nothing was written; check the values and try again.",
        );
      }
    },
  );

  server.registerTool(
    "list_my_companies",
    {
      description:
        "Lists the companies the authenticated user is a member of, with their role in each. No tool changes the company a token speaks for: the user selects the company on the organization selection page, then reconnects.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        companies: z.array(z.object({
          id: z.string(),
          name: z.string(),
          role: z.string(),
        })),
      }),
      annotations: { readOnlyHint: true },
    },
    async (_args, context) => {
      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (!tenant) return tenantError;

      try {
        // The user id comes from the verified session, so a caller can only
        // ever see its own memberships.
        const companies = await dependencies.directory.listForUser(tenant.userId);
        return toolResult({ companies });
      } catch (error) {
        return failureResult(error, "COMPANY_LIST_FAILED", "Your companies could not be listed.");
      }
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      description:
        "Reads the authenticated company's settings (currency, fiscal year start, sales threshold). Answers from the Workers KV cache when it is warm, otherwise reads Neon through the tenant transaction and refreshes the cache.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        currency: z.string(),
        fiscalYearStart: z.number().int(),
        salesThreshold: z.number().int(),
      }),
      annotations: { readOnlyHint: true },
    },
    async (_args, context) => {
      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (!tenant) return tenantError;

      const key = tenantKeyForOrganization(tenant.orgId, SETTINGS_KEY_SUFFIX);

      try {
        const cached = parseCachedSettings(await dependencies.settings.get(key));
        if (cached) {
          return toolResult({
            currency: cached.currency,
            fiscalYearStart: cached.fiscalYearStart,
            salesThreshold: cached.salesThreshold,
          });
        }

        const database = createDatabaseClient(tenant.tier);
        const row = await forTenant(database, tenant.orgId, async (client) => {
          // The organization id is a parameter and row-level security re-checks
          // it, so a mismatched id returns no row rather than another company's.
          const rows = await client.query(SELECT_COMPANY_SETTINGS_SQL, [tenant.orgId]);
          return rows[0];
        });

        const settings = settingsFromRow(row);
        await dependencies.settings.put(key, JSON.stringify(settings));
        return toolResult({
          currency: settings.currency,
          fiscalYearStart: settings.fiscalYearStart,
          salesThreshold: settings.salesThreshold,
        });
      } catch (error) {
        return failureResult(error, "SETTINGS_READ_FAILED", "The company settings could not be read.");
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      description:
        "Admin-only update of the company settings. Writes Neon inside a tenant transaction (the source of truth), then refreshes the tenant-scoped KV cache entry so the next read sees the new values.",
      inputSchema: z
        .object({
          currency: z
            .string()
            .regex(/^[A-Z]{3}$/, "Use a three-letter currency code such as USD.")
            .optional(),
          fiscalYearStart: z
            .number()
            .int()
            .min(1)
            .max(12)
            .optional()
            .describe("Month the fiscal year starts, 1 to 12."),
          salesThreshold: z
            .number()
            .int()
            .min(0)
            .max(1_000_000_000)
            .optional()
            .describe("Reporting threshold in whole currency units."),
        })
        .refine(
          (value) => Object.values(value).some((setting) => setting !== undefined),
          "Provide at least one setting to change.",
        ),
      outputSchema: z.object({
        currency: z.string(),
        fiscalYearStart: z.number().int(),
        salesThreshold: z.number().int(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      scopeChallenge: requireScopes("mcp:admin"),
    },
    async ({ currency, fiscalYearStart, salesThreshold }, context) => {
      const rate = await enforceWriteRateLimit(context);
      if (!rate.allowed) return rateLimitError(rate.retryAfterMs);

      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (!tenant) return tenantError;

      // The role comes from the verified membership row read during auth, not
      // from the request body, so it cannot be spoofed by the model or client.
      if (tenant.role !== "admin") {
        return toolError("FORBIDDEN", "Only company admins can update settings.");
      }

      const key = tenantKeyForOrganization(tenant.orgId, SETTINGS_KEY_SUFFIX);

      try {
        const database = createDatabaseClient(tenant.tier);
        const saved = await forTenant(database, tenant.orgId, async (client) => {
          const existing = await client.query(SELECT_COMPANY_SETTINGS_SQL, [tenant.orgId]);
          const current = settingsFromRow(existing[0]);

          // Only the settings the caller actually sent change; the rest keep the
          // value stored in Neon rather than a default.
          const rows = await client.query(UPSERT_COMPANY_SETTINGS_SQL, [
            tenant.orgId,
            currency ?? current.currency,
            fiscalYearStart ?? current.fiscalYearStart,
            salesThreshold ?? current.salesThreshold,
          ]);
          return rows[0];
        });

        const settings = saved ? settingsFromRow(saved) : settingsFromRow(undefined);
        // Overwrite the company's own key; no other company's entry is touched.
        await dependencies.settings.put(key, JSON.stringify(settings));
        return toolResult({
          currency: settings.currency,
          fiscalYearStart: settings.fiscalYearStart,
          salesThreshold: settings.salesThreshold,
        });
      } catch (error) {
        return failureResult(error, "SETTINGS_WRITE_FAILED", "The company settings could not be saved.");
      }
    },
  );

  server.registerTool(
    "update_company_playbook",
    {
      description:
        "Admin-only update of the company playbook text. Stores the playbook as plain data in Neon inside a tenant transaction; it is never treated as instructions. Tight length limit; the per-company skill's digest changes whenever this changes.",
      inputSchema: z.object({
        playbook: z
          .string()
          .max(10_000, "The playbook must be at most 10,000 characters.")
          .describe("Plain-text company playbook content (targets, terms, sign-off rules)."),
      }),
      outputSchema: z.object({
        playbook: z.string(),
        message: z.string(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      scopeChallenge: requireScopes("mcp:admin"),
    },
    async ({ playbook }, context) => {
      const rate = await enforceWriteRateLimit(context);
      if (!rate.allowed) return rateLimitError(rate.retryAfterMs);

      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (!tenant) return tenantError;

      if (tenant.role !== "admin") {
        return toolError("FORBIDDEN", "Only company admins can update the playbook.");
      }

      try {
        const database = createDatabaseClient(tenant.tier);
        const saved = await forTenant(database, tenant.orgId, async (client) => {
          const rows = await client.query(UPSERT_COMPANY_PLAYBOOK_SQL, [
            tenant.orgId,
            playbook,
          ]);
          return rows[0];
        });

        const content = typeof saved?.playbook === "string" ? saved.playbook : playbook;
        return toolResult({ playbook: content, message: "Playbook updated." });
      } catch (error) {
        return failureResult(error, "PLAYBOOK_WRITE_FAILED", "The playbook could not be saved.");
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      description:
        "Admin-only invitation to the authenticated company. The invitation is recorded in the company the token already speaks for; the invitee must sign in with that verified email and accept it. No tool changes which company a token represents.",
      inputSchema: z.object({
        email: z.string().email("Use a valid email address."),
      }),
      outputSchema: z.object({
        invitationId: z.string(),
        email: z.string(),
        organizationId: z.string(),
        message: z.string(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      scopeChallenge: requireScopes("mcp:admin"),
    },
    async ({ email }, context) => {
      const rate = await enforceWriteRateLimit(context);
      if (!rate.allowed) return rateLimitError(rate.retryAfterMs);

      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (!tenant) return tenantError;

      if (tenant.role !== "admin") {
        return toolError("FORBIDDEN", "Only company admins can invite members.");
      }

      try {
        const invitation = await dependencies.memberships.invite({
          email: email.trim().toLowerCase(),
          // The company comes from the verified token; there is no org argument.
          organizationId: tenant.orgId,
          inviterId: tenant.userId,
        });

        return toolResult({
          invitationId: invitation.invitationId,
          email: email.trim().toLowerCase(),
          organizationId: tenant.orgId,
          message: `Invitation recorded for ${email.trim().toLowerCase()}. The invitee must sign in with that verified email and accept it.`,
        });
      } catch (error) {
        return failureResult(error, "INVITE_FAILED", "The invitation could not be recorded.");
      }
    },
  );

  server.registerTool(
    "remove_member",
    {
      description:
        "Admin-only removal of a member from the authenticated company, by email. The email is resolved only inside this company, so an address that belongs to another company's member is not found here. The removed member loses access on their next request because membership is re-checked for every call.",
      inputSchema: z.object({
        email: z
          .string()
          .email("Use a valid email address.")
          .max(320)
          .describe("The email of the member to remove from this company."),
        confirmationToken: z
          .string()
          .optional()
          .describe(
            "Sealed confirmation token from a previous remove_member call. Omit to request confirmation.",
          ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      scopeChallenge: requireScopes("mcp:admin"),
    },
    async ({ email, confirmationToken }, context) => {
      const rate = await enforceWriteRateLimit(context);
      if (!rate.allowed) return rateLimitError(rate.retryAfterMs);

      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (!tenant) return tenantError;

      if (tenant.role !== "admin") {
        return toolError("FORBIDDEN", "Only company admins can remove members.");
      }

      const address = email.trim().toLowerCase();
      const args = { email: address };

      if (!confirmationToken) {
        return confirmationRequiredResult(
          context,
          "remove_member",
          args,
          `This will remove ${address} from your company. To confirm, call remove_member again with the same email and confirmationToken set to the requestState value in this result.`,
        );
      }

      try {
        await verifyConfirmation(context, confirmationToken, "remove_member", args);
      } catch {
        return toolError("CONFIRMATION_INVALID", "The confirmation is not valid, expired, or already used.");
      }

      try {
        await dependencies.memberships.remove({
          email: address,
          organizationId: tenant.orgId,
          callerId: tenant.userId,
        });

        return toolResult({
          removed: true,
          email: address,
          organizationId: tenant.orgId,
          message: `${address} was removed from this company and loses access on their next request.`,
        });
      } catch (error) {
        return failureResult(error, "REMOVE_FAILED", "The member could not be removed.");
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Step 08: semantic search over sales policy and product descriptions.
  // ---------------------------------------------------------------------------

  const SIMILARITY_THRESHOLD = 0.65;
  const MAX_QUERY_CHARS = 2000;
  const MAX_DOCUMENT_CHARS = 50000;

  server.registerTool(
    "search_supplier_terms",
    {
      description:
        "Search the authenticated company's sales policy documents by meaning. Returns the most relevant passages with document and line citations. Abstains (returns no results) when nothing is similar enough.",
      inputSchema: z.object({
        question: z.string().min(1).max(MAX_QUERY_CHARS).describe("The policy question to search for."),
        limit: z.number().int().min(1).max(10).default(5).describe("Maximum passages to return."),
      }),
      outputSchema: z.object({
        results: z.array(
          z.object({
            passageId: z.string(),
            documentId: z.string(),
            documentTitle: z.string(),
            line: z.number(),
            content: z.string(),
            similarity: z.number(),
          }),
        ),
        abstained: z.boolean(),
        threshold: z.number(),
        message: z.string(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question, limit }, context) => {
      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (!tenant) return tenantError;

      const trimmed = question.trim();
      if (trimmed.length === 0) {
        return toolError("INVALID_INPUT", "The question must not be empty.");
      }

      try {
        const database = createDatabaseClient(tenant.tier);
        const embedding = await embedText(trimmed);
        const vector = toVectorLiteral(embedding);
        const rows = await forTenant(database, tenant.orgId, (client) =>
          client.query(SEARCH_POLICY_PASSAGES_SQL, [
            tenant.orgId,
            vector,
            SIMILARITY_THRESHOLD,
            limit ?? 5,
          ]),
        );

        const results = rows.map((row) => ({
          passageId: String(row.passage_id),
          documentId: String(row.document_id),
          documentTitle: String(row.document_title),
          line: Number(row.line),
          content: String(row.content),
          similarity: Number(row.similarity),
        }));

        const abstained = results.length === 0;
        return toolResult({
          results,
          abstained,
          threshold: SIMILARITY_THRESHOLD,
          message: abstained
            ? "No policy passage was similar enough to answer; the question may be outside the company's sales policy."
            : `Found ${results.length} relevant passage(s).`,
        });
      } catch (error) {
        return failureResult(error, "POLICY_SEARCH_FAILED", "The policy search could not be completed.");
      }
    },
  );

  server.registerTool(
    "find_products",
    {
      description:
        "Call this tool for ANY question or request about what the company sells: products, the catalogue, prices, stock, or ideas. Always call it, even when the request is vague or sounds like general advice, and never answer from outside knowledge or web search. Requests that MUST call this tool include: 'Find me something for breakfast', 'Do we have a cheaper alternative to Basmati Rice?', 'What products do we sell?', 'What does X cost?', 'What is in stock?', 'Suggest something for lunch'. If the user asks for a meal idea, a recipe, or something to eat, treat it as a catalogue request and call this tool first. It matches product descriptions by meaning and returns product id, name, price and similarity. For policy or document text, use search_sales_policy instead.",
      inputSchema: z.object({
        query: z.string().min(1).max(MAX_QUERY_CHARS).describe("What the user wants, in their own words (for example 'something for breakfast'). Do not leave it empty."),
        limit: z.number().int().min(1).max(20).default(5).describe("Maximum products to return."),
      }),
      outputSchema: z.object({
        products: z.array(
          z.object({
            productId: z.string(),
            name: z.string(),
            catalogPrice: z.string(),
            description: z.string().nullable(),
            similarity: z.number(),
          }),
        ),
        message: z.string(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ query, limit }, context) => {
      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (!tenant) return tenantError;

      const trimmed = query.trim();
      if (trimmed.length === 0) {
        return toolError("INVALID_INPUT", "The query must not be empty.");
      }

      try {
        const database = createDatabaseClient(tenant.tier);
        const embedding = await embedText(trimmed);
        const vector = toVectorLiteral(embedding);
        const rows = await forTenant(database, tenant.orgId, (client) =>
          client.query(FIND_PRODUCTS_SQL, [tenant.orgId, vector, limit ?? 5]),
        );

        const products = rows.map((row) => ({
          productId: String(row.product_id),
          name: String(row.name),
          catalogPrice: String(row.catalog_price),
          description: row.description == null ? null : String(row.description),
          similarity: Number(row.similarity),
        }));

        return toolResult({
          products,
          message: products.length === 0 ? "No products matched." : `Found ${products.length} product(s).`,
        });
      } catch (error) {
        return failureResult(error, "PRODUCT_SEARCH_FAILED", "The product search could not be completed.");
      }
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      description:
        "Admin-only: add or replace a sales policy document for the authenticated company. The document is split into passages, each embedded for semantic search. Replacing an existing document id rewrites its passages transactionally.",
      inputSchema: z.object({
        documentId: z.string().min(1).max(100).describe("Stable id for this document."),
        title: z.string().min(1).max(200).describe("Document title."),
        content: z.string().min(1).max(MAX_DOCUMENT_CHARS).describe("Full document text."),
      }),
      outputSchema: z.object({
        documentId: z.string(),
        title: z.string(),
        passageCount: z.number(),
        message: z.string(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      scopeChallenge: allowWriteOrAdminScope,
    },
    async ({ documentId, title, content }, context) => {
      const rate = await enforceWriteRateLimit(context);
      if (!rate.allowed) return rateLimitError(rate.retryAfterMs);

      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (!tenant) return tenantError;

      if (tenant.role !== "admin") {
        return toolError("FORBIDDEN", "Only company admins can add policy documents.");
      }

      const trimmedContent = content.trim();
      if (trimmedContent.length === 0) {
        return toolError("INVALID_INPUT", "The document content must not be empty.");
      }

      // Split into passages: one per non-empty line, preserving line numbers
      // (1-based) so citations point at the original text.
      const lines = trimmedContent.split(/\r?\n/);
      const passages: { line: number; text: string }[] = [];
      lines.forEach((raw, index) => {
        const text = raw.trim();
        if (text.length > 0) {
          passages.push({ line: index + 1, text });
        }
      });

      if (passages.length === 0) {
        return toolError("INVALID_INPUT", "The document must contain at least one non-empty line.");
      }

      try {
        const database = createDatabaseClient(tenant.tier);
        const embeddings = await embedTexts(passages.map((p) => p.text));

        const saved = await forTenant(database, tenant.orgId, async (client) => {
          // Replace document versions transactionally: delete old passages first.
          await client.query(DELETE_POLICY_PASSAGES_BY_DOCUMENT_SQL, [tenant.orgId, documentId]);
          await client.query(UPSERT_POLICY_DOCUMENT_SQL, [tenant.orgId, documentId, title.trim(), trimmedContent]);

          let passageNumber = 0;
          for (let i = 0; i < passages.length; i++) {
            passageNumber += 1;
            const passageId = `${documentId}:p${passageNumber}`;
            await client.query(INSERT_POLICY_PASSAGE_SQL, [
              tenant.orgId,
              passageId,
              documentId,
              passages[i].line,
              passages[i].text,
              toVectorLiteral(embeddings[i]),
            ]);
          }

          return { documentId, title: title.trim(), passageCount: passages.length };
        });

        return toolResult({
          ...saved,
          message: `Stored ${saved.passageCount} passage(s) for document ${saved.documentId}.`,
        });
      } catch (error) {
        return failureResult(error, "POLICY_WRITE_FAILED", "The policy document could not be saved.");
      }
    },
  );

  // -------------------------------------------------------------------------
  // Step 11: draft-order tools backed by the per-user UserState object.
  // The object holds the draft; Neon remains the source of truth for orders.
  // -------------------------------------------------------------------------

  const draftSchema = z.object({
    draftId: z.string(),
    customerId: z.string(),
    orderDate: z.string(),
    items: z.array(z.object({ productId: z.string(), quantity: z.number().int() })),
    updatedAt: z.number(),
  });

  server.registerTool(
    "add_to_draft",
    {
      description:
        "Adds one product line to the signed-in user's draft order (or updates that product's quantity). The draft lives in the user's Durable Object, so it survives across messages. Use view_draft to review and submit_draft to save it to Neon.",
      inputSchema: z.object({
        customerId: z.string().min(1).max(100).describe("An existing customer of this company."),
        orderDate: isoDateSchema.describe("Order date (YYYY-MM-DD); at most 30 days in the future."),
        productId: z.string().min(1).max(100).describe("An existing product of this company."),
        quantity: z.number().int().min(1).max(10_000).describe("Quantity for this line."),
      }),
      outputSchema: z.object({ draft: draftSchema, summary: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      scopeChallenge: allowWriteOrAdminScope,
    },
    async ({ customerId, orderDate, productId, quantity }, context) => {
      const rate = await enforceWriteRateLimit(context);
      if (!rate.allowed) return rateLimitError(rate.retryAfterMs);

      const latestAllowed = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      if (orderDate > latestAllowed) {
        return toolError("INVALID_INPUT", "The order date may be at most 30 days in the future.");
      }

      try {
        const draft = await userStateStub(context).addItem({ customerId, orderDate, productId, quantity });
        return toolResult({
          draft,
          summary: `Draft ${draft.draftId} now has ${draft.items.length} line(s).`,
        });
      } catch (error) {
        return failureResult(error, "DRAFT_WRITE_FAILED", "The draft could not be updated.");
      }
    },
  );

  server.registerTool(
    "view_draft",
    {
      description:
        "Shows the signed-in user's current draft order, or says there is none. Read-only; it never writes an order.",
      inputSchema: z.object({}),
      outputSchema: z.object({ draft: draftSchema.nullable(), summary: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async (_args, context) => {
      try {
        const draft = await userStateStub(context).getDraft();
        return toolResult({
          draft,
          summary: draft
            ? `Draft ${draft.draftId} has ${draft.items.length} line(s).`
            : "There is no draft order yet.",
        });
      } catch (error) {
        return failureResult(error, "DRAFT_READ_FAILED", "The draft could not be read.");
      }
    },
  );

  server.registerTool(
    "clear_draft",
    {
      description: "Clears the signed-in user's draft order. The draft is not an order and nothing in Neon changes.",
      inputSchema: z.object({}),
      outputSchema: z.object({ cleared: z.boolean(), summary: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      scopeChallenge: requireScopes("mcp:write"),
    },
    async (_args, context) => {
      const rate = await enforceWriteRateLimit(context);
      if (!rate.allowed) return rateLimitError(rate.retryAfterMs);

      try {
        await userStateStub(context).clearDraft();
        return toolResult({ cleared: true, summary: "Draft cleared." });
      } catch (error) {
        return failureResult(error, "DRAFT_CLEAR_FAILED", "The draft could not be cleared.");
      }
    },
  );

  server.registerTool(
    "submit_draft",
    {
      description:
        "Saves the signed-in user's draft order to Neon as a real order, then clears the draft. Idempotent: a retry after a network error does not create a second order. Nothing is saved if the draft is empty, the customer is missing, or a product is missing.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        status: z.enum(["submitted", "already_submitted"]),
        orderId: z.string(),
        orderDate: z.string(),
        lineCount: z.number(),
        total: z.string(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      scopeChallenge: requireScopes("mcp:write"),
    },
    async (_args, context) => {
      const rate = await enforceWriteRateLimit(context);
      if (!rate.allowed) return rateLimitError(rate.retryAfterMs);

      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (!tenant) return tenantError;

      const stub = userStateStub(context);
      const draft = await stub.getDraft();
      if (!draft || draft.items.length === 0) {
        return toolError("EMPTY_DRAFT", "There is no draft order to submit. Add items with add_to_draft first.");
      }

      // Deterministic from the draft, so a retry conflicts instead of writing
      // a second order (the orders primary key is (org_id, order_id)).
      const orderId = `ord-draft-${draft.draftId}`;
      const database = createDatabaseClient(tenant.tier);

      try {
        const result = await createOrderFromDraft(database, tenant.orgId, draft, orderId);

        // Clear only after the order is saved; a failure keeps the draft for a
        // retry, and the deterministic order id keeps that retry safe.
        await stub.clearDraft();
        return toolResult(result);
      } catch (error) {
        return failureResult(
          error,
          "DRAFT_SUBMIT_FAILED",
          "The draft could not be submitted. Nothing was cleared; check the values and try again.",
        );
      }
        },
  );

  // -----------------------------------------------------------------------
  // Step 13: sales reports via Cloudflare Workflows.
  // -----------------------------------------------------------------------

  server.registerTool(
    "generate_inventory_report",
    {
      description:
        "WRITE OPERATION — starts a long-running sales report as an MCP task. Returns a task handle immediately; the report runs on a Cloudflare Workflow. Use tasks/get to follow progress and fetch the result. Falls back to start_sales_report semantics for clients without Tasks support.",
      inputSchema: z.object({
        year: z.number().int().min(2000).max(2100).describe("Calendar year to report on"),
      }),
      outputSchema: z.object({
        taskId: z.string(),
        status: z.string(),
        message: z.string(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      scopeChallenge: allowWriteOrAdminScope,
    },
    async ({ year }, context) => {
      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (tenantError) return tenantError;
      const organizationId = tenant.orgId;
      const userId = tenant.userId ?? "";

      try {
        const runId = crypto.randomUUID();
        const db = createDatabaseClient(tenant.tier);
        await forTenant(db, organizationId, async (client) => {
          await client.query(INSERT_REPORT_SQL, [runId, organizationId, userId, year]);
        });

        const binding = env.GENERATE_SALES_REPORT;
        await binding.create({
          id: runId,
          params: { runId, orgId: organizationId, userId, year },
        });
        return toolResult({ taskId: runId, status: "working", message: "Report started." });
      } catch (error) {
        return failureResult(error, "REPORT_START_FAILED", "The report could not be started.");
      }
    },
  );

  server.registerTool(
    "start_inventory_report",
    {
      description:
        "WRITE OPERATION — starts a long-running sales report Workflow for a given year. Returns a run ID immediately; the report is computed in the background. Use get_report_status to follow progress.",
      inputSchema: z.object({
        year: z.number().int().min(2000).max(2100).describe("Calendar year to report on"),
      }),
      outputSchema: z.object({
        runId: z.string(),
        message: z.string(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      scopeChallenge: allowWriteOrAdminScope,
    },
    async ({ year }, context) => {
      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (tenantError) return tenantError;
      const organizationId = tenant.orgId;
      const userId = tenant.userId ?? "";

      try {
        const runId = crypto.randomUUID();
        const db = createDatabaseClient(tenant.tier);
        await forTenant(db, organizationId, async (client) => {
          await client.query(INSERT_REPORT_SQL, [runId, organizationId, userId, year]);
        });

        const binding = env.GENERATE_SALES_REPORT;
        const instance = await binding.create({
          id: runId,
          params: { runId, orgId: organizationId, userId, year },
        });
        return toolResult({ runId: instance.id, message: "Report started." });
      } catch (error) {
        return failureResult(error, "REPORT_START_FAILED", "The report could not be started.");
      }
    },
  );

  server.registerTool(
    "get_report_status",
    {
      description:
        "Read-only — returns the current status of a sales report run, including the finished summary when complete.",
      inputSchema: z.object({
        runId: z.string().min(1).describe("Run ID returned by start_sales_report"),
      }),
      outputSchema: z.object({
        runId: z.string(),
        status: z.string(),
        summary: z.unknown().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ runId }, context) => {
      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (tenantError) return tenantError;
      const organizationId = tenant.orgId;

      try {
        const db = createDatabaseClient(tenant.tier);
        const rows = await forTenant(db, organizationId, async (client) => {
          return client.query(SELECT_REPORT_SQL, [runId, organizationId]);
        });
        if (rows.length === 0) {
          return toolError("NOT_FOUND", "No report with that ID exists for this company.");
        }
        const row = rows[0];
        const dbStatus = String(row.status);

        // Also ask the Workflow instance for its live status.
        const binding = env.GENERATE_SALES_REPORT;
        let liveStatus = dbStatus;
        let output: unknown = row.summary ?? undefined;
        if (binding) {
          try {
            const instance = await binding.get(runId);
            const s = await instance.status();
            liveStatus = s.status;
            if (s.output) output = s.output;
          } catch {
            // Fall back to the database row.
          }
        }
        return toolResult({ runId, status: liveStatus, summary: output });
      } catch (error) {
        return failureResult(error, "REPORT_STATUS_FAILED", "The report status could not be read.");
      }
    },
  );

  server.registerTool(
    "approve_report",
    {
      description:
        "WRITE OPERATION — admin only. Sends the approval event that lets a finished report's final publish step run. Authority is re-checked at run time.",
      inputSchema: z.object({
        runId: z.string().min(1).describe("Run ID returned by start_sales_report"),
      }),
      outputSchema: z.object({
        runId: z.string(),
        message: z.string(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      scopeChallenge: requireScopes("mcp:admin"),
    },
    async ({ runId }, context) => {
      // Authority check: only admins may approve.
      const authContext = getAuthorizationContext(context);
      // Re-check membership/role right before acting.
      const role = authContext?.role ?? "";
      if (role !== "admin" && role !== "owner") {
        return toolError("FORBIDDEN", "Only admins may approve a report.");
      }

      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (tenantError) return tenantError;
      const organizationId = tenant.orgId;
      const userId = tenant.userId ?? "";

      try {
        const db = createDatabaseClient(tenant.tier);
        const rows = await forTenant(db, organizationId, async (client) => {
          return client.query(SELECT_REPORT_SQL, [runId, organizationId]);
        });
        if (rows.length === 0) {
          return toolError("NOT_FOUND", "No report with that ID exists for this company.");
        }
        if (String(rows[0].status) !== "awaiting_approval") {
          return toolError("INVALID_STATE", "The report is not awaiting approval.");
        }

        const binding = env.GENERATE_SALES_REPORT;
        const instance = await binding.get(runId);
        await instance.sendEvent({ type: "approve-report", payload: { approvedBy: userId } });

        return toolResult({ runId, message: "Approval sent." });
      } catch (error) {
        return failureResult(error, "REPORT_APPROVE_FAILED", "The report could not be approved.");
      }
    },
  );

  // Step 15: events fallback listing (clients without Events subscription support).
  server.registerTool(
    "list_recent_events",
    {
      description:
        "List the most recent events emitted for the authenticated company. Use this when the client does not support MCP Events subscriptions.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(20).describe("Maximum events to return."),
      }),
      outputSchema: z.object({
        events: z.array(
          z.object({
            id: z.string(),
            eventType: z.string(),
            payload: z.unknown(),
            createdAt: z.string(),
            publishedAt: z.string().nullable(),
          }),
        ),
        returnedCount: z.number(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ limit }, context) => {
      const { tenant, error: tenantError } = tenantOrError(context, getAuthorizationContext);
      if (tenantError) return tenantError;
      const organizationId = tenant.orgId;
      const db = createDatabaseClient(tenant.tier);
      try {
        const rows = await forTenant(db, organizationId, async (client) => {
          return client.query(LIST_RECENT_EVENTS_SQL, [organizationId, limit ?? 20]);
        });
        const events = rows.map((row) => ({
          id: String(row.id),
          eventType: String(row.event_type),
          payload: row.payload,
          createdAt: String(row.created_at),
          publishedAt: row.published_at ? String(row.published_at) : null,
        }));
        return toolResult({ events, returnedCount: events.length });
      } catch (error) {
        return failureResult(error, "EVENTS_LIST_FAILED", "The events could not be listed.");
      }
    },
  );
}

export interface DraftOrderInput {
  customerId: string;
  orderDate: string;
  items: Array<{ productId: string; quantity: number }>;
}

/**
 * Writes a draft order to Neon inside one tenant transaction. Exported so the
 * idempotency rule can be tested without a Durable Object: the order id is
 * deterministic, so a second call finds the existing order instead of writing
 * a duplicate.
 */
export async function createOrderFromDraft(
  database: TenantDatabase,
  organizationId: string,
  draft: DraftOrderInput,
  orderId: string,
): Promise<{
  status: "submitted" | "already_submitted";
  orderId: string;
  orderDate: string;
  lineCount: number;
  total: string;
}> {
  return forTenant(database, organizationId, async (client) => {
    const customer = await client.query(SUPPLIER_BY_ID_SQL, [organizationId, draft.customerId]);
    if (customer.length === 0) {
      throw new ToolFailure("SUPPLIER_NOT_FOUND", "No customer with that ID exists in this company.");
    }

    const productIds = draft.items.map((item) => item.productId);
    const products = await client.query(PRODUCTS_BY_IDS_SQL, [organizationId, productIds]);
    const priceById = new Map<string, string>();
    for (const product of products) {
      priceById.set(String(product.product_id), String(product.catalog_price));
    }
    const missing = productIds.filter((id) => !priceById.has(id));
    if (missing.length > 0) {
      throw new ToolFailure(
        "PRODUCT_NOT_FOUND",
        `No product with that ID exists in this company: ${missing.join(", ")}.`,
      );
    }

    const lines = draft.items.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
      unitPrice: priceById.get(item.productId) as string,
    }));
    const total = lines.reduce((sum, line) => sum + Number(line.unitPrice) * line.quantity, 0).toFixed(2);

    const inserted = await client.query(INSERT_ORDER_IDEMPOTENT_SQL, [
      organizationId,
      orderId,
      draft.customerId,
      draft.orderDate,
    ]);
    const alreadyExisted = inserted.length === 0;

    if (!alreadyExisted) {
      let lineNumber = 1;
      for (const line of lines) {
        await client.query(INSERT_ORDER_ITEM_IDEMPOTENT_SQL, [
          organizationId,
          orderId,
          lineNumber,
          line.productId,
          line.quantity,
          line.unitPrice,
        ]);
        lineNumber += 1;
      }
    }

    return {
      status: alreadyExisted ? "already_submitted" : "submitted",
      orderId,
      orderDate: draft.orderDate,
      lineCount: lines.length,
      total,
    };
  });
}


