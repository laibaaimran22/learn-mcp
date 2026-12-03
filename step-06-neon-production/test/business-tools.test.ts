import { isCallToolResult, McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { registerBusinessTools } from "../src/business-tools";
import type { DatabaseClient, DatabaseRow } from "../src/database";
import type { TenantDatabase } from "../src/tenant";

/**
 * Records every statement the tools run and replays queued result rows.
 * The set_config statement is answered empty, exactly as Postgres would.
 */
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
) {
  const server = new McpServer({ name: "test-business-tools", version: "1.0.0" });
  const registerTool = vi.spyOn(server, "registerTool");
  registerBusinessTools(
    server,
    () => ({ organizationId: "test-organization" }),
    () => database,
  );

  const registration = registerTool.mock.calls.find(([toolName]) => toolName === name);
  if (!registration) throw new Error(`Tool ${name} was not registered.`);

  const result = await registration[2](args as never, {} as ServerContext);
  if (!isCallToolResult(result)) throw new Error(`Tool ${name} did not return an MCP tool result.`);
  const text = result.content.find((block) => block.type === "text");
  if (text?.type !== "text") throw new Error(`Tool ${name} returned no text content.`);
  return { result, payload: JSON.parse(text.text) as Record<string, unknown> };
}

describe("Step 06 business tool payloads", () => {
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
      "answer_business_question",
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

  it("pages list_orders with a keyset cursor instead of an offset", async () => {
    const firstPage = [
      { order_id: "ord-003", order_date: "2025-03-03", customer_id: "cus-1", customer_name: "A", line_count: 1, order_total: "10.00" },
      { order_id: "ord-002", order_date: "2025-03-02", customer_id: "cus-1", customer_name: "A", line_count: 1, order_total: "20.00" },
    ];
    const database = new FixtureDatabase([firstPage]);
    const { payload } = await callBusinessTool("list_orders", { limit: 1 }, database);

    expect(payload).toEqual(expect.objectContaining({ hasMore: true, returnedCount: 1 }));
    expect(typeof payload.nextCursor).toBe("string");
    expect(database.calls[0].parameters[0]).toBe("test-organization");

    const listCall = database.calls.find((call) => call.statement.includes("LIMIT $8"));
    expect(listCall?.statement).not.toContain("OFFSET");
    expect(listCall?.parameters[7]).toBe(2);
  });

  it("rejects a malformed cursor with INVALID_CURSOR", async () => {
    const { payload } = await callBusinessTool(
      "list_orders",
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
      "get_sales_summary",
      { groupBy: "month", limit: 2 },
      new FixtureDatabase([groups]),
    );

    expect(payload).toEqual(expect.objectContaining({
      groupBy: "month",
      returnedCount: 2,
      totalGroups: 12,
      truncated: true,
    }));
  });

  it("creates an order with the catalog price copied onto each line", async () => {
    const products = [
      { product_id: "prod-1", catalog_price: "125.00" },
      { product_id: "prod-2", catalog_price: "50.00" },
    ];
    const database = new FixtureDatabase([
      [{ customer_id: "cus-1" }],
      products,
      [],
      [],
      [],
    ]);

    const { payload } = await callBusinessTool(
      "create_order",
      {
        customerId: "cus-1",
        orderDate: "2025-03-01",
        items: [
          { productId: "prod-1", quantity: 2 },
          { productId: "prod-2", quantity: 1 },
        ],
      },
      database,
    );

    expect(payload).toEqual(expect.objectContaining({ lineCount: 2, total: "300.00" }));
    const itemInserts = database.calls.filter((call) => call.statement.includes("INSERT INTO public.order_items"));
    expect(itemInserts).toHaveLength(2);
    expect(itemInserts.map((call) => call.parameters[5])).toEqual(["125.00", "50.00"]);
  });

  it("returns the same not-found payload for a missing customer and an unknown one", async () => {
    const args = { customerId: "cus-x", orderDate: "2025-03-01", items: [{ productId: "prod-1", quantity: 1 }] };
    const first = await callBusinessTool("create_order", args, new FixtureDatabase([[], []]));
    const second = await callBusinessTool("create_order", args, new FixtureDatabase([[], []]));

    expect(first.payload.error).toBe("CUSTOMER_NOT_FOUND");
    expect(second.payload).toEqual(first.payload);
  });

  it("rolls back and writes nothing when a product is unknown", async () => {
    const database = new FixtureDatabase([
      [{ customer_id: "cus-1" }],
      [{ product_id: "prod-1", catalog_price: "10.00" }],
    ]);

    const { payload } = await callBusinessTool(
      "create_order",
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
      "create_order",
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
});
