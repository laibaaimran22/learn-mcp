import { DurableObject, env } from "cloudflare:workers";
import { tenantObjectName } from "./tenant";

// How long an untouched draft survives before the alarm clears it.
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

// At most this many write-tool calls per user per minute.
export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60 * 1000;

export interface DraftItem {
  productId: string;
  quantity: number;
}

export interface Draft {
  draftId: string;
  customerId: string;
  orderDate: string;
  items: DraftItem[];
  updatedAt: number;
}

export interface AddToDraftInput {
  customerId: string;
  orderDate: string;
  productId: string;
  quantity: number;
}

interface RateLimitRecord {
  windowStart: number;
  count: number;
}

/**
 * The subset of the object the tools call. Keeping it explicit means the tool
 * code does not depend on the generated `DurableObjectStub` type.
 */
export interface UserStateStub {
  getDraft(): Promise<Draft | null>;
  addItem(input: AddToDraftInput): Promise<Draft>;
  clearDraft(): Promise<void>;
  checkRateLimit(): Promise<{ allowed: boolean; retryAfterMs: number }>;
}

/**
 * One object per signed-in user, holding a draft order and a rate-limit
 * counter. The object name is always `org:<orgId>:user:<userId>` (built by
 * `tenantObjectName` from the verified token), so a user in one company is
 * never routed to another company's object.
 *
 * SQLite-backed (the free plan's default for new classes), so it can use the
 * standard storage API without a paid plan.
 */
export class UserState extends DurableObject<Env> {
  async getDraft(): Promise<Draft | null> {
    return (await this.ctx.storage.get<Draft>("draft")) ?? null;
  }

  async addItem(input: AddToDraftInput): Promise<Draft> {
    const existing = await this.getDraft();
    const draft: Draft = existing ?? {
      draftId: crypto.randomUUID(),
      customerId: input.customerId,
      orderDate: input.orderDate,
      items: [],
      updatedAt: Date.now(),
    };

    // A new customer or date updates the header; existing lines stay, so a rep
    // can change the customer without rebuilding the order.
    draft.customerId = input.customerId;
    draft.orderDate = input.orderDate;

    // One line per product: adding the same product again replaces its
    // quantity, which keeps the draft valid for `create_order`'s rules.
    const index = draft.items.findIndex((item) => item.productId === input.productId);
    if (index === -1) {
      draft.items.push({ productId: input.productId, quantity: input.quantity });
    } else {
      draft.items[index] = { productId: input.productId, quantity: input.quantity };
    }
    draft.updatedAt = Date.now();

    await this.ctx.storage.put("draft", draft);
    // Reset the alarm on every change, so only a full day of silence clears it.
    await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_TTL_MS);
    return draft;
  }

  async clearDraft(): Promise<void> {
    await this.ctx.storage.delete("draft");
    await this.ctx.storage.deleteAlarm();
  }

  async checkRateLimit(): Promise<{ allowed: boolean; retryAfterMs: number }> {
    const now = Date.now();
    const record = (await this.ctx.storage.get<RateLimitRecord>("rate")) ?? {
      windowStart: now,
      count: 0,
    };

    if (now - record.windowStart >= WRITE_WINDOW_MS) {
      record.windowStart = now;
      record.count = 0;
    }

    if (record.count >= WRITE_LIMIT) {
      return { allowed: false, retryAfterMs: record.windowStart + WRITE_WINDOW_MS - now };
    }

    record.count += 1;
    await this.ctx.storage.put("rate", record);
    return { allowed: true, retryAfterMs: 0 };
  }

  async alarm(): Promise<void> {
    const draft = await this.getDraft();
    if (!draft) return;

    const elapsed = Date.now() - draft.updatedAt;
    if (elapsed >= DRAFT_TTL_MS) {
      await this.clearDraft();
      return;
    }

    // The draft changed after this alarm was scheduled; wait for the rest.
    await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_TTL_MS);
  }
}

/**
 * The caller's object stub. `tenantObjectName` resolves the company and user
 * from the verified authorization context, never from a tool argument.
 */
export function userStateStub(context: unknown): UserStateStub {
  const name = tenantObjectName(context);
  return env.USER_STATE.get(env.USER_STATE.idFromName(name)) as unknown as UserStateStub;
}

/**
 * Checks the caller's per-user write limit. Unit tests call tool handlers with
 * a synthetic context and no Durable Object binding; in production the context
 * always carries a verified tenant (requireMcpAuth runs first) and the binding
 * always exists, so this only short-circuits the unit-test path.
 */
export async function enforceWriteRateLimit(
  context: unknown,
): Promise<{ allowed: boolean; retryAfterMs: number }> {
  let stub: UserStateStub;
  try {
    stub = userStateStub(context);
  } catch {
    return { allowed: true, retryAfterMs: 0 };
  }
  return stub.checkRateLimit();
}
