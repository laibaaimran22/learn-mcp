import { describe, expect, it } from "vitest";
import {
  BUSINESS_QUESTIONS,
  answerBusinessQuestion,
  buildBusinessQuery,
  compareDesigns,
} from "../src/business-queries";
import type { DatabaseClient, DatabaseRow } from "../src/database";

class RecordingDatabase implements DatabaseClient {
  calls: Array<{ statement: string; parameters: readonly string[] }> = [];
  responses: DatabaseRow[][] = [];

  async query(statement: string, parameters: readonly string[]): Promise<DatabaseRow[]> {
    this.calls.push({ statement, parameters });
    return this.responses.shift() ?? [];
  }
}

describe("fixed Step 06 business queries", () => {
  it("defines ten question templates with tenant predicates in both designs", () => {
    expect(BUSINESS_QUESTIONS).toHaveLength(10);

    for (const question of BUSINESS_QUESTIONS) {
      const flat = buildBusinessQuery(question, "flat");
      const normalized = buildBusinessQuery(question, "normalized");

      expect(flat).toContain("FROM staging.flat_sales AS f");
      expect(flat).toContain("WHERE f.org_id = $1");
      expect(normalized).toContain("WHERE o.org_id = $1");
      expect(flat).not.toContain("SELECT *");
      expect(normalized).not.toContain("SELECT *");
    }
  });

  it("binds the authenticated organization ID as a parameter, not SQL text", async () => {
    const database = new RecordingDatabase();
    const organizationId = "org-from-verified-token";
    database.responses = [[{ month: "2025-01", revenue: "123.00" }]];

    const rows = await answerBusinessQuestion(database, "monthly_revenue", organizationId);

    expect(rows).toEqual([{ month: "2025-01", revenue: "123.00" }]);
    expect(database.calls).toHaveLength(1);
    expect(database.calls[0].parameters).toEqual([organizationId]);
    expect(database.calls[0].statement).not.toContain(organizationId);
  });

  it("compares both designs within the same authenticated company", async () => {
    const database = new RecordingDatabase();
    database.responses = [
      [{ city: "Karachi", revenue: "500.00" }],
      [{ city: "Karachi", revenue: "500.00" }],
    ];

    const result = await compareDesigns(database, "sales_by_city", "org-tenant-a");

    expect(result.resultsMatch).toBe(true);
    expect(result.designNotes.length).toBeGreaterThan(0);
    expect(database.calls).toHaveLength(2);
    expect(database.calls.map((call) => call.parameters)).toEqual([
      ["org-tenant-a"],
      ["org-tenant-a"],
    ]);
  });
});
