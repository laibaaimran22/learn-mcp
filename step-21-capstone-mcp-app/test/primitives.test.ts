import { describe, expect, it } from "vitest";
import { BUSINESS_QUESTIONS } from "../src/business-queries";
import { createTestUser, mcpRequest, responseBody } from "./helpers";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

describe("Step 06 sales tools", () => {
  it("registers the three read-only sales tools and exposes only fixed question choices", async () => {
    const user = await createTestUser();
    const response = await mcpRequest(user.token, "tools/list", {});
    expect(response.status).toBe(200);

    const body: unknown = await responseBody(response);
    const result = isRecord(body) && isRecord(body.result) ? body.result : undefined;
    const tools = result?.tools;
    expect(Array.isArray(tools)).toBe(true);
    if (!Array.isArray(tools)) throw new Error("tools/list did not return a tool list.");

    const toolByName = new Map(
      tools.filter(isRecord).map((tool) => [tool.name, tool]),
    );
    expect(toolByName.has("describe_schema")).toBe(true);
    expect(toolByName.has("answer_inventory_question")).toBe(true);
    expect(toolByName.has("compare_designs")).toBe(true);
    expect(toolByName.has("list_company_members")).toBe(true);
    expect([...toolByName.keys()].some((name) => String(name).includes("note"))).toBe(false);

    for (const name of ["answer_inventory_question", "compare_designs"]) {
      const tool = toolByName.get(name);
      if (!isRecord(tool) || !isRecord(tool.inputSchema) || !isRecord(tool.inputSchema.properties)) {
        throw new Error(`${name} did not expose a JSON input schema.`);
      }
      expect(tool.annotations).toEqual(expect.objectContaining({ readOnlyHint: true }));
      const properties = tool.inputSchema.properties;
      expect(Object.keys(properties)).toEqual(["question"]);
      expect(isRecord(properties.question)).toBe(true);
      if (isRecord(properties.question)) {
        expect(properties.question.enum).toEqual(BUSINESS_QUESTIONS);
      }
    }
  });
});
