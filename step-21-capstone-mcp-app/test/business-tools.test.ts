import { isCallToolResult, McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { registerBusinessTools } from "../src/business-tools";
import type { DatabaseClient, DatabaseRow } from "../src/database";
import type { TenantDatabase } from "../src/tenant";
import type { SpentTokenStore } from "../src/business-tools";

/**
 * Records every statement the tools run and replays queued result rows.
 * The set_config statement is answered empty, exactly as Postgres would.
 */
class MemorySpentTokenStore implements SpentTokenStore {
  private spent = new Set<string>();

  async isSpent(orgId: string, jti: string): Promise<boolean> {
    return this.spent.has(`${orgId}:${jti}`);
  }

  async markSpent(orgId: string, jti: string): Promise<boolean> {
    const key = `${orgId}:${jti}`;
    if (this.spent.has(key)) return false;
    this.spent.add(key);
    return true;
  }
}

class FixtureDatabase implements TenantDatabase {
  readonly calls: Array<{ statement: string; parameters: readonly unknown[] }> = [];

  constructor(private readonly responses: DatabaseRow[][]) {}

  async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client: DatabaseClient = {
      query: async (statement, parameters) => {
        this.calls.push({ statement, parameters });
        if (statement.includes("set_config")) return [];
        return this.responses.shift() ?? [];
      },
    };
    return work(client);
  }

  get insertCalls() {
    return this.calls.filter((call) => call.statement.includes("INSERT INTO"));
  }
}

async function callBusinessTool(
  name: string,
  args: Record<string, unknown>,
  database: TenantDatabase,
  overrides?: { authorization?: () => { organizationId: string; userId?: string }; spentTokens?: SpentTokenStore },
) {
  const server = new McpServer({ name: "test-business-tools", version: "1.0.0" });
  const registerTool = vi.spyOn(server, "registerTool");
  registerBusinessTools(
    server,
    overrides?.authorization ?? (() => ({ organizationId: "test-organization", userId: "test-user" })),
    () => database,
    overrides?.spentTokens ? { spentTokens: overrides.spentTokens } : {},
  );

  const registration = registerTool.mock.calls.find(([toolName]) => toolName === name);
  if (!registration) throw new Error(`Tool ${name} was not registered.`);

  const result = await registration[2](args as never, {} as ServerContext);
  if (!isCallToolResult(result)) throw new Error(`Tool ${name} did not return an MCP tool result.`);
  const text = result.content.find((block) => block.type === "text");
  if (text?.type !== "text") throw new Error(`Tool ${name} returned no text content.`);
  return { result, payload: JSON.parse(text.text) as Record<string, unknown> };
}

describe("Step 07 business tool payloads", () => {
  it("includes the schema metadata in content as well as structuredContent", async () => {
    const columns = [{
      table_schema: "public",
      table_name: "products",
      column_name: "product_id",
      data_type: "text",
      is_nullable: "NO",
      ordinal_position: 1,
    }];
    const keys = [{
      table_schema: "public",
      table_name: "products",
      constraint_name: "products_pkey",
      constraint_type: "PRIMARY KEY",
      columns: ["product_id"],
      referenced_schema: null,
      referenced_table: null,
    }];
    const database = new FixtureDatabase([columns, keys]);
    const { result, payload } = await callBusinessTool("describe_schema", {}, database);

    expect(payload).toEqual(result.structuredContent);
    expect(payload).toEqual(expect.objectContaining({
      tables: expect.arrayContaining([expect.objectContaining({ schema: "public", name: "products" })]),
      columns,
      keys,
    }));
    expect(database.calls[0].statement).toContain("set_config");
    expect(database.calls[0].parameters).toEqual(["test-organization"]);
  });

  it("includes query rows and values in content as well as structuredContent", async () => {
    const rows = [{ month: "2025-01", revenue: "123.45" }];
    const { result, payload } = await callBusinessTool(
      "answer_inventory_question",
      { question: "monthly_revenue" },
      new FixtureDatabase([rows]),
    );

    expect(payload).toEqual(result.structuredContent);
    expect(payload).toEqual({ rows });
  });

  it("includes both design result sets and trade-off notes in content", async () => {
    const flat = [{ product_id: "p-1", revenue: "250.00" }];
    const normalized = [{ product_id: "p-1", revenue: "250.00" }];
    const { result, payload } = await callBusinessTool(
      "compare_designs",
      { question: "top_products" },
      new FixtureDatabase([flat, normalized]),
    );

    expect(payload).toEqual(result.structuredContent);
    expect(payload).toEqual(expect.objectContaining({
      flat,
      normalized,
      resultsMatch: true,
      designNotes: expect.arrayContaining([expect.stringContaining("flat staging table")]),
    }));
  });

  it("pages list_purchase_orders with a keyset cursor instead of an offset", async () => {
    const firstPage = [
      { order_id: "ord-003", order_date: "2025-03-03", supplier_id: "cus-1", supplier_name: "A", line_count: 1, order_total: "10.00" },
      { order_id: "ord-002", order_date: "2025-03-02", supplier_id: "cus-1", supplier_name: "A", line_count: 1, order_total: "20.00" },
    ];
    const database = new FixtureDatabase([firstPage]);
    const { payload } = await callBusinessTool("list_purchase_orders", { limit: 1 }, database);

    expect(payload).toEqual(expect.objectContaining({ hasMore: true, returnedCount: 1 }));
    expect(typeof payload.nextCursor).toBe("string");
    expect(database.calls[0].parameters[0]).toBe("test-organization");

    const listCall = database.calls.find((call) => call.statement.includes("LIMIT $8"));
    expect(listCall?.statement).not.toContain("OFFSET");
    expect(listCall?.parameters[7]).toBe(2);
  });

  it("rejects a malformed cursor with INVALID_CURSOR", async () => {
    const { payload } = await callBusinessTool(
      "list_purchase_orders",
      { cursor: "!!!!" },
      new FixtureDatabase([]),
    );
    expect(payload.error).toBe("INVALID_CURSOR");
  });

  it("summarizes by month and reports truncation", async () => {
    const groups = [
      { bucket: "2025-03", revenue: "300.00", order_count: 2, units_sold: 4, total_groups: 12 },
      { bucket: "2025-02", revenue: "100.00", order_count: 1, units_sold: 1, total_groups: 12 },
    ];
    const { payload } = await callBusinessTool(
      "get_inventory_summary",
      { groupBy: "month", limit: 2 },
      new FixtureDatabase([[], [{ plan_id: "free", name: "Free", monthly_limit: 100 }], groups]),
    );

    expect(payload).toEqual(expect.objectContaining({
      groupBy: "month",
      returnedCount: 2,
      totalGroups: 12,
      truncated: true,
    }));
  });

  it("returns a review without writing, then creates the order when confirmed", async () => {
    const products = [
      { product_id: "prod-1", catalog_price: "125.00" },
      { product_id: "prod-2", catalog_price: "50.00" },
    ];
    const args = {
      customerId: "cus-1",
      orderDate: "2025-03-01",
      items: [
        { productId: "prod-1", quantity: 2 },
        { productId: "prod-2", quantity: 1 },
      ],
    };

    const reviewDatabase = new FixtureDatabase([[{ supplier_id: "cus-1" }], products]);
    const review = await callBusinessTool("create_purchase_order", args, reviewDatabase);

    expect(review.payload).toEqual(
      expect.objectContaining({
        status: "confirmation_required",
        order: expect.objectContaining({ total: "300.00" }),
      }),
    );
    expect(reviewDatabase.insertCalls).toHaveLength(0);

    // The review result carries the sealed token in `_meta` only, which is what
    // the widget reads and the model never sees.
    const reviewMeta = (review.result as { _meta?: Record<string, unknown> })._meta;
    const confirmationToken = reviewMeta?.confirmationToken;
    expect(typeof confirmationToken).toBe("string");

    const writeDatabase = new FixtureDatabase([[{ supplier_id: "cus-1" }], products, [], [], []]);
    const { payload } = await callBusinessTool(
      "create_purchase_order",
      { ...args, confirmationToken },
      writeDatabase,
    );

    expect(payload).toEqual(expect.objectContaining({ status: "created", lineCount: 2, total: "300.00" }));
    const itemInserts = writeDatabase.calls.filter((call) => call.statement.includes("INSERT INTO public.purchase_order_items"));
    expect(itemInserts).toHaveLength(2);
    expect(itemInserts.map((call) => call.parameters[5])).toEqual(["125.00", "50.00"]);
  });

  it("refuses a write when the confirmation token is missing or forged", async () => {
    const products = [{ product_id: "prod-1", catalog_price: "10.00" }];
    const args = {
      customerId: "cus-1",
      orderDate: "2025-03-01",
      items: [{ productId: "prod-1", quantity: 1 }],
    };

    const database = new FixtureDatabase([[{ supplier_id: "cus-1" }], products]);
    const { payload } = await callBusinessTool(
      "create_purchase_order",
      { ...args, confirmationToken: "forged.token" },
      database,
    );

    expect(payload.error).toBe("CONFIRMATION_INVALID");
    expect(database.insertCalls).toHaveLength(0);
  });

  it("refuses a token issued for different order values", async () => {
    const products = [{ product_id: "prod-1", catalog_price: "10.00" }];
    const args = {
      customerId: "cus-1",
      orderDate: "2025-03-01",
      items: [{ productId: "prod-1", quantity: 1 }],
    };

    const review = await callBusinessTool(
      "create_purchase_order",
      args,
      new FixtureDatabase([[{ supplier_id: "cus-1" }], products]),
    );
    const confirmationToken = (review.result as { _meta?: Record<string, unknown> })._meta
      ?.confirmationToken;

    const database = new FixtureDatabase([[{ supplier_id: "cus-1" }], products]);
    const { payload } = await callBusinessTool(
      "create_purchase_order",
      { ...args, items: [{ productId: "prod-1", quantity: 2 }], confirmationToken },
      database,
    );

    expect(payload.error).toBe("CONFIRMATION_MISMATCH");
    expect(database.insertCalls).toHaveLength(0);
  });

  it("returns the same not-found payload for a missing customer and an unknown one", async () => {
    const args = { customerId: "cus-x", orderDate: "2025-03-01", items: [{ productId: "prod-1", quantity: 1 }] };
    const first = await callBusinessTool("create_purchase_order", args, new FixtureDatabase([[], []]));
    const second = await callBusinessTool("create_purchase_order", args, new FixtureDatabase([[], []]));

    expect(first.payload.error).toBe("SUPPLIER_NOT_FOUND");
    expect(second.payload).toEqual(first.payload);
  });

  it("rolls back and writes nothing when a product is unknown", async () => {
    const database = new FixtureDatabase([
      [{ supplier_id: "cus-1" }],
      [{ product_id: "prod-1", catalog_price: "10.00" }],
    ]);

    const { payload } = await callBusinessTool(
      "create_purchase_order",
      {
        customerId: "cus-1",
        orderDate: "2025-03-01",
        items: [
          { productId: "prod-1", quantity: 1 },
          { productId: "prod-missing", quantity: 1 },
        ],
      },
      database,
    );

    expect(payload.error).toBe("PRODUCT_NOT_FOUND");
    expect(database.insertCalls).toHaveLength(0);
  });

  it("rejects duplicate product lines before touching the database", async () => {
    const database = new FixtureDatabase([]);
    const { payload } = await callBusinessTool(
      "create_purchase_order",
      {
        customerId: "cus-1",
        orderDate: "2025-03-01",
        items: [
          { productId: "prod-1", quantity: 1 },
          { productId: "prod-1", quantity: 2 },
        ],
      },
      database,
    );

    expect(payload.error).toBe("INVALID_INPUT");
    expect(database.calls).toHaveLength(0);
  });

  it("rejects missing user ID with TENANT_CONTEXT_MISSING", async () => {
    const products = [{ product_id: "prod-1", catalog_price: "10.00" }];
    const args = {
      customerId: "cus-1",
      orderDate: "2025-03-01",
      items: [{ productId: "prod-1", quantity: 1 }],
    };

    const { payload } = await callBusinessTool(
      "create_purchase_order",
      args,
      new FixtureDatabase([[{ supplier_id: "cus-1" }], products]),
      { authorization: () => ({ organizationId: "test-organization" }) },
    );

    expect(payload.error).toBe("TENANT_CONTEXT_MISSING");
  });

  it("rejects empty user ID with TENANT_CONTEXT_MISSING", async () => {
    const products = [{ product_id: "prod-1", catalog_price: "10.00" }];
    const args = {
      customerId: "cus-1",
      orderDate: "2025-03-01",
      items: [{ productId: "prod-1", quantity: 1 }],
    };

    const { payload } = await callBusinessTool(
      "create_purchase_order",
      args,
      new FixtureDatabase([[{ supplier_id: "cus-1" }], products]),
      { authorization: () => ({ organizationId: "test-organization", userId: "   " }) },
    );

    expect(payload.error).toBe("TENANT_CONTEXT_MISSING");
  });

  it("rejects a malformed confirmation token", async () => {
    const products = [{ product_id: "prod-1", catalog_price: "10.00" }];
    const args = {
      customerId: "cus-1",
      orderDate: "2025-03-01",
      items: [{ productId: "prod-1", quantity: 1 }],
    };

    const malformedTokens = ["", "not-a-token", "a.b.c.d", "...."];
    for (const badToken of malformedTokens) {
      const database = new FixtureDatabase([[{ supplier_id: "cus-1" }], products]);
      const { payload } = await callBusinessTool(
        "create_purchase_order",
        { ...args, confirmationToken: badToken },
        database,
      );
      expect(payload.error).toBe("CONFIRMATION_INVALID");
      expect(database.insertCalls).toHaveLength(0);
    }
  });

  it("rejects an expired confirmation token", async () => {
    const products = [{ product_id: "prod-1", catalog_price: "10.00" }];
    const args = {
      customerId: "cus-1",
      orderDate: "2025-03-01",
      items: [{ productId: "prod-1", quantity: 1 }],
    };

    // Issue a token, then advance time past its 10-minute TTL.
    vi.useFakeTimers();
    const review = await callBusinessTool(
      "create_purchase_order",
      args,
      new FixtureDatabase([[{ supplier_id: "cus-1" }], products]),
    );
    const confirmationToken = (review.result as { _meta?: Record<string, unknown> })._meta
      ?.confirmationToken as string;
    expect(typeof confirmationToken).toBe("string");

    // Advance 11 minutes.
    vi.advanceTimersByTime(11 * 60 * 1000);

    const database = new FixtureDatabase([[{ supplier_id: "cus-1" }], products]);
    const { payload } = await callBusinessTool(
      "create_purchase_order",
      { ...args, confirmationToken },
      database,
    );

    expect(payload.error).toBe("CONFIRMATION_EXPIRED");
    expect(database.insertCalls).toHaveLength(0);
    vi.useRealTimers();
  });

  it("rejects a replayed confirmation token", async () => {
    const products = [{ product_id: "prod-1", catalog_price: "10.00" }];
    const args = {
      customerId: "cus-1",
      orderDate: "2025-03-01",
      items: [{ productId: "prod-1", quantity: 1 }],
    };

    const spentTokens = new MemorySpentTokenStore();
    const review = await callBusinessTool(
      "create_purchase_order",
      args,
      new FixtureDatabase([[{ supplier_id: "cus-1" }], products]),
      { spentTokens },
    );
    const confirmationToken = (review.result as { _meta?: Record<string, unknown> })._meta
      ?.confirmationToken as string;

    // First confirm succeeds.
    const writeDb1 = new FixtureDatabase([[{ supplier_id: "cus-1" }], products, [], [], []]);
    const first = await callBusinessTool(
      "create_purchase_order",
      { ...args, confirmationToken },
      writeDb1,
      { spentTokens },
    );
    expect(first.payload.status).toBe("created");

    // Replay with the same token is rejected.
    const writeDb2 = new FixtureDatabase([[{ supplier_id: "cus-1" }], products, [], [], []]);
    const replay = await callBusinessTool(
      "create_purchase_order",
      { ...args, confirmationToken },
      writeDb2,
      { spentTokens },
    );
    expect(replay.payload.error).toBe("CONFIRMATION_REPLAYED");
    expect(writeDb2.insertCalls).toHaveLength(0);
  });

  it("rejects concurrent replay attempts with the same token", async () => {
    const products = [{ product_id: "prod-1", catalog_price: "10.00" }];
    const args = {
      customerId: "cus-1",
      orderDate: "2025-03-01",
      items: [{ productId: "prod-1", quantity: 1 }],
    };

    const spentTokens = new MemorySpentTokenStore();
    const review = await callBusinessTool(
      "create_purchase_order",
      args,
      new FixtureDatabase([[{ supplier_id: "cus-1" }], products]),
      { spentTokens },
    );
    const confirmationToken = (review.result as { _meta?: Record<string, unknown> })._meta
      ?.confirmationToken as string;

    // Two concurrent confirm attempts with the same token.
    const db1 = new FixtureDatabase([[{ supplier_id: "cus-1" }], products, [], [], []]);
    const db2 = new FixtureDatabase([[{ supplier_id: "cus-1" }], products, [], [], []]);
    const [result1, result2] = await Promise.all([
      callBusinessTool("create_purchase_order", { ...args, confirmationToken }, db1, { spentTokens }),
      callBusinessTool("create_purchase_order", { ...args, confirmationToken }, db2, { spentTokens }),
    ]);

    const statuses = [result1.payload.status, result2.payload.status];
    const errors = [result1.payload.error, result2.payload.error];
    // Exactly one should succeed.
    expect(statuses.filter((s) => s === "created")).toHaveLength(1);
    expect(errors.filter((e) => e === "CONFIRMATION_REPLAYED")).toHaveLength(1);
  });

  it("does not create an order when confirmation fails", async () => {
    const products = [{ product_id: "prod-1", catalog_price: "10.00" }];
    const args = {
      customerId: "cus-1",
      orderDate: "2025-03-01",
      items: [{ productId: "prod-1", quantity: 1 }],
    };

    // Forged token → confirmation fails, no order created.
    const database = new FixtureDatabase([[{ supplier_id: "cus-1" }], products]);
    const { payload } = await callBusinessTool(
      "create_purchase_order",
      { ...args, confirmationToken: "forged.token" },
      database,
    );
    expect(payload.error).toBe("CONFIRMATION_INVALID");
    expect(database.insertCalls).toHaveLength(0);
  });

  it("creates exactly one order on successful confirmation", async () => {
    const products = [{ product_id: "prod-1", catalog_price: "10.00" }];
    const args = {
      customerId: "cus-1",
      orderDate: "2025-03-01",
      items: [{ productId: "prod-1", quantity: 1 }],
    };

    const spentTokens = new MemorySpentTokenStore();
    const review = await callBusinessTool(
      "create_purchase_order",
      args,
      new FixtureDatabase([[{ supplier_id: "cus-1" }], products]),
      { spentTokens },
    );
    const confirmationToken = (review.result as { _meta?: Record<string, unknown> })._meta
      ?.confirmationToken as string;

    const writeDatabase = new FixtureDatabase([[{ supplier_id: "cus-1" }], products, [], [], []]);
    const { payload } = await callBusinessTool(
      "create_purchase_order",
      { ...args, confirmationToken },
      writeDatabase,
      { spentTokens },
    );

    expect(payload.status).toBe("created");
    expect(writeDatabase.insertCalls.filter((c) => c.statement.includes("INSERT INTO public.purchase_orders")).length).toBe(1);
  });

  it("creates no order on cancellation (no confirm call)", async () => {
    const products = [{ product_id: "prod-1", catalog_price: "10.00" }];
    const args = {
      customerId: "cus-1",
      orderDate: "2025-03-01",
      items: [{ productId: "prod-1", quantity: 1 }],
    };

    // Review only — no confirm call.
    const database = new FixtureDatabase([[{ supplier_id: "cus-1" }], products]);
    const review = await callBusinessTool("create_purchase_order", args, database);

    expect(review.payload.status).toBe("confirmation_required");
    expect(database.insertCalls).toHaveLength(0);
  });
});
