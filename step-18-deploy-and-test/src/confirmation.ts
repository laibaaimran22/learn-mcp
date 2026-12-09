import { createRequestStateCodec } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";


// ---------------------------------------------------------------------------
// Confirmation / sealed request state for destructive tools.
//
// A stateless MCP server cannot keep a "pending deletion" in memory, so it
// seals the confirmation context into `requestState` and gets it back on the
// retry. The codec (SDK v2) signs it with HMAC-SHA256, adds a short expiry
// and a constant-time bind check. We additionally bind the payload to the
// company, user, tool name and a hash of the arguments, and track single use
// in D1 (`spent_confirmation_tokens`) so a confirmation cannot be replayed.
// ---------------------------------------------------------------------------

export const CONFIRMATION_TTL_SECONDS = 300;

export interface ConfirmationPayload {
  tool: string;
  orgId: string;
  userId: string;
  argsHash: string;
  jti: string;
  issuedAt: number;
}

/** Canonical, stable hash of the arguments a confirmation is bound to. */
export async function hashArguments(args: unknown): Promise<string> {
  const canonical = JSON.stringify(args ?? null);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Extracts the verified company/user from an MCP server context. */
function authContext(ctx: any): { orgId: string; userId: string } {
  const authInfo =
    typeof ctx?.http === "object" && ctx.http !== null ? ctx.http.authInfo : ctx?.authInfo;
  const extra = typeof authInfo === "object" && authInfo !== null ? (authInfo as any).extra : undefined;
  const authCtx =
    typeof extra === "object" && extra !== null ? (extra as any).authorizationContext : undefined;
  const orgId = typeof authCtx?.organizationId === "string" ? authCtx.organizationId : "";
  const userId = typeof authCtx?.userId === "string" ? authCtx.userId : "";
  if (!orgId || !userId) throw new Error("Authenticated context is unavailable.");
  return { orgId, userId };
}

let cachedCodec: ReturnType<typeof createRequestStateCodec<ConfirmationPayload>> | null = null;

export function getConfirmationCodec() {
  if (cachedCodec) return cachedCodec;
  const key = env.CONFIRMATION_HMAC_SECRET;
  if (!key || key.length < 32) {
    throw new Error("CONFIRMATION_HMAC_SECRET must be at least 32 bytes.");
  }
  cachedCodec = createRequestStateCodec<ConfirmationPayload>({
    key,
    ttlSeconds: CONFIRMATION_TTL_SECONDS,
    bind: (ctx: any) => {
      const { orgId, userId } = authContext(ctx);
      return `org:${orgId}\u0000user:${userId}`;
    },
  });
  return cachedCodec;
}

/** Single-use tracking backed by D1. Throws if the token was already spent. */
export async function consumeConfirmationToken(orgId: string, jti: string): Promise<void> {
  const existing = await env.DB.prepare(
    "SELECT 1 AS present FROM spent_confirmation_tokens WHERE org_id = ? AND jti = ?",
  )
    .bind(orgId, jti)
    .first<{ present: number }>();
  if (existing) {
    throw new Error("CONFIRMATION_REPLAYED");
  }
  await env.DB.prepare(
    "INSERT INTO spent_confirmation_tokens (org_id, jti, spent_at) VALUES (?, ?, ?)",
  )
    .bind(orgId, jti, new Date().toISOString())
    .run();
}

/**
 * Mint a sealed confirmation token for a destructive call. The returned string
 * is opaque to the client; it can be echoed back as `confirmationToken`.
 */
export async function mintConfirmation(
  ctx: any,
  tool: string,
  args: unknown,
): Promise<string> {
  const { orgId, userId } = authContext(ctx);
  const argsHash = await hashArguments(args);
  const payload: ConfirmationPayload = {
    tool,
    orgId,
    userId,
    argsHash,
    jti: crypto.randomUUID(),
    issuedAt: Date.now(),
  };
  return getConfirmationCodec().mint(payload, ctx);
}

/**
 * Verify + consume a confirmation token. Throws on missing/expired/tampered/
 * cross-tenant/cross-user/replayed tokens.
 */
export async function verifyConfirmation(
  ctx: any,
  token: string,
  tool: string,
  args: unknown,
): Promise<ConfirmationPayload> {
  const { orgId, userId } = authContext(ctx);
  const argsHash = await hashArguments(args);
  const codec = getConfirmationCodec();
  const payload = await codec.verify(token, ctx);
  if (payload.tool !== tool) throw new Error("CONFIRMATION_TOOL_MISMATCH");
  if (payload.orgId !== orgId) throw new Error("CONFIRMATION_CROSS_TENANT");
  if (payload.userId !== userId) throw new Error("CONFIRMATION_CROSS_USER");
  if (payload.argsHash !== argsHash) throw new Error("CONFIRMATION_ARGS_CHANGED");
  await consumeConfirmationToken(orgId, payload.jti);
  return payload;
}

/** Convenience: build an `input_required` result carrying a sealed requestState and a form elicitation. */
export async function confirmationRequiredResult(
  ctx: any,
  tool: string,
  args: unknown,
  message: string,
): Promise<any> {
  const { orgId, userId } = authContext(ctx);
  const requestState = await getConfirmationCodec().mint(
    {
      tool,
      orgId,
      userId,
      argsHash: await hashArguments(args),
      jti: crypto.randomUUID(),
      issuedAt: Date.now(),
    },
    ctx,
  );
  // Return a plain tool result carrying the sealed token, instead of an
  // `input_required` result. Some MCP clients (Claude, ChatGPT) auto-drive
  // the elicitation loop and re-call the tool without the token, which loops
  // forever; a normal result lets the model read the token and call again with
  // `confirmationToken` set to it. The sealed token is opaque to the model but
  // can be echoed back verbatim.
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            status: "confirmation_required",
            message,
            requestState,
            nextStep:
              "Call this tool again with the same arguments plus confirmationToken set to the requestState value above.",
          },
          null,
          2,
        ),
      },
    ],
    structuredContent: {
      status: "confirmation_required",
      message,
      requestState,
    },
  };
}
