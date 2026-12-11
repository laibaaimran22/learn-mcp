import { McpServer, isCallToolResult, type ServerContext } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { registerBusinessTools } from "../../src/business-tools";
import { RecordingDatabase } from "../company-harness";

/**
 * These call the real `add_to_draft`, `view_draft`, `clear_draft` and
 * `submit_draft` handlers against a real `UserState` Durable Object, with the
 * database replaced by a recorder. They cover the wiring the object's own tests
 * cannot: that the draft survives separate tool calls, that submit saves the
 * order before clearing, that a failed submit keeps the draft, and that the
 * write limit is applied by the tools.
 *
 * Every test uses its own object name. Durable Object storage outlives a single
 * test (and a single run), so a shared name would let one test's draft leak into
 * the next one.
 */

type Authorization = {
  userId: string;
  organizationId: string;
  role: string;
  tier: "shared" | "enterprise";
};

type ToolResult = { isError: boolean; text: string; payload: Record<string, unknown> };

const RUN = crypto.randomUUID().slice(0, 8);

/** A fresh company + user, so no earlier test or run can share the object. */
function authz(label: string, organizationId = `draft-tools-company-${RUN}`): Authorization {
  return { userId: `draft-tools-${RUN}-${label}`, organizationId, role: "member", tier: "shared" };
}

function contextFor(authorization: Authorization): ServerContext {
  // The same shape `requireMcpAuth` attaches: `http.authInfo.extra`.
  return {
    http: { authInfo: { extra: { authorizationContext: authorization } } },
  } as unknown as ServerContext;
}

function readAuthorization(context: unknown): Authorization {
  const value = context as {
    http?: { authInfo?: { extra?: { authorizationContext?: Authorization } } };
  };
  const authorization = value.http?.authInfo?.extra?.authorizationContext;
  if (!authorization) throw new Error("Test context has no authorization.");
  return authorization;
}

function harness(database: RecordingDatabase) {
  const server = new McpServer({ name: "test-draft-tools", version: "1.0.0" });
  const registerTool = vi.spyOn(server, "registerTool");
  registerBusinessTools(server, readAuthorization, () => database);

  async function call(
    name: string,
    args: Record<string, unknown>,
    authorization: Authorization,
  ): Promise<ToolResult> {
    const registration = registerTool.mock.calls.find(([toolName]) => toolName === name);
    if (!registration) throw new Error(`Tool ${name} was not registered.`);

    const result = await registration[2](args as never, contextFor(authorization));
    if (!isCallToolResult(result)) throw new Error(`Tool ${name} did not return a tool result.`);
    const block = result.content.find((entry) => entry.type === "text");
    const text = block && block.type === "text" ? block.text : "";
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(text) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    return { isError: result.isError === true, text, payload };
  }

  return { call };
}

const today = () => new Date().toISOString().slice(0, 10);

describe("Step 11 draft tools", () => {
  it("keeps one user's draft across separate calls and never shows it to another user", async () => {
    const { call } = harness(new RecordingDatabase());
    const alice = authz("alice");
    const bob = authz("bob");

    const first = await call(
      "add_to_draft",
      { customerId: "cust-1", orderDate: today(), productId: "prod-1", quantity: 2 },
      alice,
    );
    expect(first.isError).toBe(false);

    const second = await call(
      "add_to_draft",
      { customerId: "cust-1", orderDate: today(), productId: "prod-2", quantity: 3 },
      alice,
    );
    expect(second.isError).toBe(false);

    await call(
      "add_to_draft",
      { customerId: "cust-9", orderDate: today(), productId: "prod-9", quantity: 5 },
      bob,
    );

    const aliceDraft = (await call("view_draft", {}, alice)).payload.draft as {
      items: Array<{ productId: string }>;
    };
    const bobDraft = (await call("view_draft", {}, bob)).payload.draft as {
      items: Array<{ productId: string; quantity: number }>;
    };

    expect(aliceDraft.items.map((item) => item.productId)).toEqual(["prod-1", "prod-2"]);
    expect(bobDraft.items).toEqual([{ productId: "prod-9", quantity: 5 }]);

    // The same user ID in a second company is a different object and draft.
    const elsewhere = await call("view_draft", {}, authz("alice", `draft-tools-other-${RUN}`));
    expect(elsewhere.payload.draft).toBeNull();
  });

  it("saves the order, then clears the draft", async () => {
    const database = new RecordingDatabase([
      [{ customer_id: "cust-1" }],
      [{ product_id: "prod-1", catalog_price: "12.50" }],
      [{ order_id: "ord-draft-from-mock" }],
    ]);
    const { call } = harness(database);
    const alice = authz("submit");

    await call(
      "add_to_draft",
      { customerId: "cust-1", orderDate: today(), productId: "prod-1", quantity: 2 },
      alice,
    );
    const review = await call("submit_draft", {}, alice);
    const confirmationToken = review.payload.requestState as string;
    expect(typeof confirmationToken).toBe("string");
    const submitted = await call("submit_draft", { confirmationToken }, alice);

    expect(submitted.isError).toBe(false);
    expect(submitted.payload.status).toBe("submitted");
    expect(submitted.payload.total).toBe("25.00");

    const orderInsert = database.queries.find((query) => query.statement.includes("INSERT INTO public.orders"));
    // The order id is derived from the draft id, so a retry conflicts instead
    // of writing a second order.
    expect(String(orderInsert?.parameters[1])).toMatch(/^ord-draft-/);

    expect((await call("view_draft", {}, alice)).payload.draft).toBeNull();
  });

  it("keeps the draft when the order cannot be saved", async () => {
    const database = new RecordingDatabase([[]]); // no customer with that id
    const { call } = harness(database);
    const alice = authz("failed-submit");

    await call(
      "add_to_draft",
      { customerId: "cust-missing", orderDate: today(), productId: "prod-1", quantity: 1 },
      alice,
    );
    const review = await call("submit_draft", {}, alice);
    const confirmationToken = review.payload.requestState as string;
    const submitted = await call("submit_draft", { confirmationToken }, alice);

    expect(submitted.isError).toBe(true);
    expect(submitted.payload.error).toBe("CUSTOMER_NOT_FOUND");
    expect(database.queries.some((query) => query.statement.includes("INSERT INTO public.orders"))).toBe(false);

    const draft = (await call("view_draft", {}, alice)).payload.draft as { items: unknown[] };
    expect(draft.items).toHaveLength(1);
  });

  it("refuses to submit an empty draft", async () => {
    const { call } = harness(new RecordingDatabase());

    const submitted = await call("submit_draft", {}, authz("empty"));

    expect(submitted.isError).toBe(true);
    expect(submitted.payload.error).toBe("EMPTY_DRAFT");
  });

  it("refuses submit_draft with a forged confirmation token and writes nothing", async () => {
    const database = new RecordingDatabase();
    const { call } = harness(database);
    const alice = authz("forged-submit");

    await call(
      "add_to_draft",
      { customerId: "cust-1", orderDate: today(), productId: "prod-1", quantity: 1 },
      alice,
    );
    const submitted = await call("submit_draft", { confirmationToken: "forged.token" }, alice);

    expect(submitted.isError).toBe(true);
    expect(submitted.payload.error).toBe("CONFIRMATION_INVALID");
    expect(
      database.queries.some((query) => query.statement.includes("INSERT INTO public.orders")),
    ).toBe(false);
  });

  it("clears the draft on request and then shows none", async () => {
    const { call } = harness(new RecordingDatabase());
    const alice = authz("clear");

    await call(
      "add_to_draft",
      { customerId: "cust-1", orderDate: today(), productId: "prod-1", quantity: 1 },
      alice,
    );
    const cleared = await call("clear_draft", {}, alice);

    expect(cleared.isError).toBe(false);
    expect(cleared.payload.cleared).toBe(true);
    expect((await call("view_draft", {}, alice)).payload.draft).toBeNull();
  });

  it("allows 20 writes a minute, refuses the 21st, and never limits a read", async () => {
    const { call } = harness(new RecordingDatabase());
    const limited = authz("rate-limited");

    for (let i = 0; i < 20; i += 1) {
      const allowed = await call(
        "add_to_draft",
        { customerId: "cust-1", orderDate: today(), productId: `prod-${i}`, quantity: 1 },
        limited,
      );
      expect(allowed.isError).toBe(false);
    }

    const denied = await call(
      "add_to_draft",
      { customerId: "cust-1", orderDate: today(), productId: "prod-x", quantity: 1 },
      limited,
    );
    expect(denied.isError).toBe(true);
    expect(denied.payload.error).toBe("RATE_LIMITED");
    expect(denied.text).toMatch(/Try again in \d+ seconds/);

    // A read is not a write, so it still works while writes are limited.
    const read = await call("view_draft", {}, limited);
    expect(read.isError).toBe(false);
    expect((read.payload.draft as { items: unknown[] }).items).toHaveLength(20);

    // The limit is per user, so another user's writes are unaffected.
    const otherUser = await call(
      "add_to_draft",
      { customerId: "cust-1", orderDate: today(), productId: "prod-1", quantity: 1 },
      authz("rate-open"),
    );
    expect(otherUser.isError).toBe(false);
  });
});
