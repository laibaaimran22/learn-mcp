import { isCallToolResult, McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { registerBusinessTools } from "../src/business-tools";
import type { DatabaseClient, DatabaseRow } from "../src/database";

class FixtureDatabase implements DatabaseClient {
  constructor(private readonly responses: DatabaseRow[][]) {}

  async query(): Promise<DatabaseRow[]> {
    const response = this.responses.shift();
    if (!response) throw new Error("The tool requested more fixture rows than expected.");
    return response;
  }
}

async function callBusinessTool(
  name: string,
  args: Record<string, unknown>,
  database: DatabaseClient,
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
  return result;
}

describe("business tool MCP payloads", () => {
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
    const result = await callBusinessTool(
      "describe_schema",
      {},
      new FixtureDatabase([columns, keys]),
    );
    const text = result.content.find((block) => block.type === "text");

    expect(text?.type).toBe("text");
    if (text?.type !== "text") throw new Error("Schema result did not include text content.");
    const payload: unknown = JSON.parse(text.text);
    expect(payload).toEqual(result.structuredContent);
    expect(payload).toEqual(expect.objectContaining({
      tables: expect.arrayContaining([expect.objectContaining({ schema: "public", name: "products" })]),
      columns,
      keys,
    }));
  });

  it("includes query rows and values in content as well as structuredContent", async () => {
    const rows = [{ month: "2025-01", revenue: "123.45" }];
    const result = await callBusinessTool(
      "answer_business_question",
      { question: "monthly_revenue" },
      new FixtureDatabase([rows]),
    );
    const text = result.content.find((block) => block.type === "text");

    expect(text?.type).toBe("text");
    if (text?.type !== "text") throw new Error("Query result did not include text content.");
    const payload: unknown = JSON.parse(text.text);
    expect(payload).toEqual(result.structuredContent);
    expect(payload).toEqual({ rows });
  });

  it("includes both design result sets and trade-off notes in content", async () => {
    const flat = [{ product_id: "p-1", revenue: "250.00" }];
    const normalized = [{ product_id: "p-1", revenue: "250.00" }];
    const result = await callBusinessTool(
      "compare_designs",
      { question: "top_products" },
      new FixtureDatabase([flat, normalized]),
    );
    const text = result.content.find((block) => block.type === "text");

    expect(text?.type).toBe("text");
    if (text?.type !== "text") throw new Error("Comparison did not include text content.");
    const payload: unknown = JSON.parse(text.text);
    expect(payload).toEqual(result.structuredContent);
    expect(payload).toEqual(expect.objectContaining({
      flat,
      normalized,
      resultsMatch: true,
      designNotes: expect.arrayContaining([expect.stringContaining("flat staging table")]),
    }));
  });
});
