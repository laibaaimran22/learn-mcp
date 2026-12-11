import { describe, expect, it } from "vitest";
import { tenantScopedStatements } from "../src/sql";

/**
 * The separate query check (book lesson 19.10).
 *
 * Row-level security hides another company's rows at run time, so a query that
 * forgot `org_id = $1` still looks safe in a data matrix: it simply returns
 * nothing. This check reads the SQL itself, which is the only way to catch it.
 */
describe("tenant predicate check", () => {
  const statements = tenantScopedStatements();

  it("covers every business statement, including the fixed reports", () => {
    expect(statements.length).toBeGreaterThanOrEqual(28);
    expect(statements.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(["list_purchase_orders", "summary_by_month", "customer_by_id", "flat:top_products"]),
    );
  });

  it("gives every business statement an explicit org_id predicate", () => {
    const missing = statements
      .filter((entry) => !/org_id\s*=\s*\$1/.test(entry.sql))
      .map((entry) => entry.name);
    expect(missing).toEqual([]);
  });

  it("never selects every column", () => {
    const offenders = statements
      .filter((entry) => /select\s+\*/i.test(entry.sql))
      .map((entry) => entry.name);
    expect(offenders).toEqual([]);
  });

  it("never disables row-level security or relies on a bypass", () => {
    for (const entry of statements) {
      expect(entry.sql).not.toMatch(/row_security\s*=\s*off/i);
      expect(entry.sql).not.toMatch(/bypassrls/i);
    }
  });

  it("pages with a keyset predicate rather than an offset", () => {
    const listOrders = statements.find((entry) => entry.name === "list_purchase_orders");
    expect(listOrders?.sql).toContain("$6::date IS NULL");
    expect(listOrders?.sql).not.toMatch(/offset/i);
  });
});
