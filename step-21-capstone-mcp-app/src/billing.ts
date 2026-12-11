import { env } from "cloudflare:workers";
import { forTenant, tenantKeyForOrganization } from "./tenant";
import type { TenantDatabase } from "./tenant";
import type { DatabaseClient } from "./database";

export interface CompanyPlan {
  planId: string;
  planName: string;
  monthlyLimit: number;
}

export function currentPeriod(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export async function getCompanyPlan(orgId: string, database: TenantDatabase): Promise<CompanyPlan> {
  try {
    return await forTenant(database, orgId, async (client) => {
      await client.query(
        "INSERT INTO company_plans (org_id, plan_id) VALUES ($1, 'free') ON CONFLICT (org_id) DO NOTHING",
        [orgId],
      );
      const rows = await client.query(
        "SELECT cp.plan_id, p.name, p.monthly_limit FROM company_plans cp JOIN plans p ON p.id = cp.plan_id WHERE cp.org_id = $1",
        [orgId],
      );
      const row = rows[0];
      if (!row) return { planId: "free", planName: "Free", monthlyLimit: 100 };
      return {
        planId: String(row.plan_id),
        planName: String(row.name),
        monthlyLimit: Number(row.monthly_limit),
      };
    });
  } catch {
    return { planId: "free", planName: "Free", monthlyLimit: 100 };
  }
}

export async function checkUsage(
  orgId: string,
  limit: number,
): Promise<{ allowed: boolean; count: number; limit: number }> {
  try {
    const stub = env.USAGE_COUNTER.getByName(tenantKeyForOrganization(orgId));
    return await stub.tryIncrement(currentPeriod(), limit);
  } catch {
    return { allowed: true, count: 0, limit };
  }
}

export async function getUsage(orgId: string): Promise<number> {
  try {
    const stub = env.USAGE_COUNTER.getByName(tenantKeyForOrganization(orgId));
    return await stub.getCount(currentPeriod());
  } catch {
    return 0;
  }
}

export async function recordCheckoutSession(
  sessionId: string,
  orgId: string,
  planId: string,
  database: TenantDatabase,
): Promise<void> {
  await database.transaction(async (client: DatabaseClient) => {
    await client.query(
      "INSERT INTO stripe_checkout_sessions (session_id, org_id, plan_id) VALUES ($1, $2, $3) ON CONFLICT (session_id) DO NOTHING",
      [sessionId, orgId, planId],
    );
  });
}

export async function createCheckoutSession(
  orgId: string,
  planId: string,
  priceId: string,
  successUrl: string,
  cancelUrl: string,
): Promise<{ id: string; url: string }> {
  const secret = env.STRIPE_SECRET_KEY;
  if (!secret) throw new Error("STRIPE_SECRET_KEY is not set");
  const body = new URLSearchParams();
  body.set("mode", "subscription");
  body.set("success_url", successUrl);
  body.set("cancel_url", cancelUrl);
  body.set("line_items[0][price]", priceId);
  body.set("line_items[0][quantity]", "1");
  body.set("metadata[org_id]", orgId);
  body.set("metadata[plan_id]", planId);
  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Stripe checkout failed: ${res.status} ${text}`);
  }
  const json = (await res.json()) as { id: string; url: string };
  return { id: json.id, url: json.url };
}

export async function verifyWebhookSignature(
  rawBody: string,
  signature: string,
  secret: string,
): Promise<boolean> {
  const parts = signature.split(",").reduce<Record<string, string>>((acc, part) => {
    const [k, v] = part.split("=");
    if (k && v) acc[k] = v;
    return acc;
  }, {});
  const timestamp = parts["t"];
  const v1 = parts["v1"];
  if (!timestamp || !v1) return false;
  const signedPayload = `${timestamp}.${rawBody}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signedPayload));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return hex === v1;
}

export async function applyWebhookEvent(
  event: { id: string; type: string; created: number; data: { object: any } },
  database: TenantDatabase,
): Promise<void> {
  if (event.type !== "checkout.session.completed") return;
  const session = event.data.object;
  const sessionId = String(session.id);
  const lookup = await database.transaction(async (client: DatabaseClient) => {
    const rows = await client.query(
      "SELECT org_id, plan_id FROM stripe_checkout_sessions WHERE session_id = $1",
      [sessionId],
    );
    return rows[0] as { org_id: string; plan_id: string } | undefined;
  });
  if (!lookup) return;
  const orgId = String(lookup.org_id);
  const planId = String(lookup.plan_id);
  await forTenant(database, orgId, async (client) => {
    const existing = await client.query(
      "SELECT last_event_id, last_event_created_at FROM company_plans WHERE org_id = $1",
      [orgId],
    );
    const row = existing[0] as { last_event_id: string | null; last_event_created_at: string | null } | undefined;
    if (row?.last_event_id === event.id) return;
    if (row?.last_event_created_at) {
      const existingTime = new Date(row.last_event_created_at).getTime();
      const eventTime = event.created * 1000;
      if (eventTime < existingTime) return;
    }
    await client.query(
      `INSERT INTO company_plans (org_id, plan_id, stripe_session_id, status, last_event_id, last_event_created_at, updated_at)
       VALUES ($1, $2, $3, 'active', $4, $5, now())
       ON CONFLICT (org_id) DO UPDATE SET
         plan_id = $2, stripe_session_id = $3, status = 'active',
         last_event_id = $4, last_event_created_at = $5, updated_at = now()`,
      [orgId, planId, sessionId, event.id, new Date(event.created * 1000).toISOString()],
    );
  });
}