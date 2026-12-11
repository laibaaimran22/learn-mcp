import { describe, expect, it } from "vitest";
import { callCompanyTool, memorySettings, RecordingDatabase } from "../company-harness";
import type { TenantTier } from "../../src/tenant";

const COMPANY_A_KEY = "org:company-a:settings";
const COMPANY_B_KEY = "org:company-b:settings";

describe("Step 07 cross-tenant settings isolation", () => {
  it("does not serve another company's cached settings", async () => {
    const settings = memorySettings({
      [COMPANY_A_KEY]: JSON.stringify({ currency: "GBP", fiscalYearStart: 4, salesThreshold: 1 }),
    });
    const database = new RecordingDatabase([
      [{ currency: "USD", fiscal_year_start: 1, sales_threshold: 0 }],
    ]);

    const { payload } = await callCompanyTool(
      "get_company_settings",
      {},
      { organizationId: "company-b", database, settings },
    );

    // Company B reads its own row from Neon, never company A's cached copy.
    expect(payload).toEqual({ currency: "USD", fiscalYearStart: 1, salesThreshold: 0 });
    expect(database.queries[0].parameters).toEqual(["company-b"]);
    expect(settings.values.get(COMPANY_A_KEY)).toContain("GBP");
    expect(JSON.parse(settings.values.get(COMPANY_B_KEY) ?? "null")).toEqual({
      currency: "USD",
      fiscalYearStart: 1,
      salesThreshold: 0,
      playbook: "",
    });
  });

  it("ignores a company id supplied in the tool arguments", async () => {
    const settings = memorySettings();
    const database = new RecordingDatabase([
      [{ currency: "USD", fiscal_year_start: 1, sales_threshold: 0 }],
    ]);

    await callCompanyTool(
      "get_company_settings",
      { organizationId: "company-a", organizationIdOverride: "company-a" },
      { organizationId: "company-b", database, settings },
    );

    expect(database.queries[0].parameters).toEqual(["company-b"]);
    expect(settings.values.has(COMPANY_A_KEY)).toBe(false);
    expect(settings.values.has(COMPANY_B_KEY)).toBe(true);
  });

  it("refuses a call with no verified company and touches nothing", async () => {
    const { payload, database, settings } = await callCompanyTool(
      "get_company_settings",
      {},
      { organizationId: "" },
    );

    expect(payload.error).toBe("TENANT_CONTEXT_MISSING");
    expect(database.calls).toHaveLength(0);
    expect(settings.values.size).toBe(0);
  });

  it("scopes a settings write to the tenant column", async () => {
    const database = new RecordingDatabase([
      [{ currency: "USD", fiscal_year_start: 1, sales_threshold: 0 }],
      [{ currency: "EUR", fiscal_year_start: 1, sales_threshold: 0 }],
    ]);
    const settings = memorySettings();

    await callCompanyTool(
      "update_company_settings",
      { currency: "EUR" },
      { organizationId: "company-b", role: "admin", database, settings },
    );

    const select = database.queries[0];
    const upsert = database.queries.at(-1);

    expect(select.statement).toContain("WHERE organization_id = $1");
    expect(select.parameters).toEqual(["company-b"]);
    expect(upsert?.statement).toContain("ON CONFLICT (organization_id)");
    expect(upsert?.parameters[0]).toBe("company-b");
    expect(settings.values.has(COMPANY_A_KEY)).toBe(false);
    expect(settings.values.has(COMPANY_B_KEY)).toBe(true);
  });

  it("hands the tenant to Postgres as a parameter, never as SQL text", async () => {
    const database = new RecordingDatabase([[]]);

    await callCompanyTool(
      "get_company_settings",
      {},
      { organizationId: "company-b", database, settings: memorySettings() },
    );

    expect(database.calls[0]).toEqual({
      statement: "SELECT set_config('app.tenant_id', $1, true)",
      parameters: ["company-b"],
    });
    for (const call of database.queries) {
      expect(call.statement).not.toContain("company-b");
    }
  });
});

describe("Step 07 enterprise and shared routing", () => {
  it("routes an enterprise company to the enterprise database binding", async () => {
    const tiersUsed: TenantTier[] = [];

    await callCompanyTool(
      "get_company_settings",
      {},
      { tier: "enterprise", database: new RecordingDatabase([[]]), tiersUsed },
    );

    expect(tiersUsed).toEqual(["enterprise"]);
  });

  it("routes a shared company to the shared database binding", async () => {
    const tiersUsed: TenantTier[] = [];

    await callCompanyTool(
      "get_company_settings",
      {},
      { tier: "shared", database: new RecordingDatabase([[]]), tiersUsed },
    );

    expect(tiersUsed).toEqual(["shared"]);
  });

  it("uses the same tier for reads and writes of one company", async () => {
    const readTiers: TenantTier[] = [];
    const writeTiers: TenantTier[] = [];

    await callCompanyTool(
      "get_company_settings",
      {},
      { tier: "enterprise", database: new RecordingDatabase([[]]), tiersUsed: readTiers },
    );
    await callCompanyTool(
      "update_company_settings",
      { currency: "EUR" },
      {
        tier: "enterprise",
        role: "admin",
        database: new RecordingDatabase([[], [{ currency: "EUR", fiscal_year_start: 1, sales_threshold: 0 }]]),
        tiersUsed: writeTiers,
      },
    );

    expect(readTiers).toEqual(["enterprise"]);
    expect(writeTiers).toEqual(["enterprise"]);
  });
});

describe("Step 08 search tenant isolation", () => {
  it("scopes search_supplier_terms to the verified company", async () => {
    const database = new RecordingDatabase([
      [{ passage_id: "p1", document_id: "doc-a", document_title: "Doc A", line: 1, content: "rule", similarity: 0.9 }],
    ]);
    const { payload } = await callCompanyTool(
      "search_supplier_terms",
      { question: "discount rule" },
      { organizationId: "company-b", database },
    );

    expect(payload.abstained).toBe(false);
    const searchCall = database.queries.find((q) => q.statement.includes("policy_passages"));
    expect(searchCall?.parameters?.[0]).toBe("company-b");
    expect(searchCall?.statement).not.toContain("company-a");
  });

  it("abstains when no passage is close enough", async () => {
    const database = new RecordingDatabase([[]]);
    const { payload } = await callCompanyTool(
      "search_supplier_terms",
      { question: "remote work" },
      { organizationId: "company-b", database },
    );
    expect(payload.abstained).toBe(true);
    expect(payload.results).toEqual([]);
  });
});
