import type { DatabaseClient, DatabaseRow } from "./database";
import { FLAT_SOURCE, NORMALIZED_SOURCE, REPORT_SQL } from "./sql";

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "sales_by_city",
  "orders_by_month",
  "average_order_value",
  "repeat_customers",
  "largest_orders",
  "units_sold_by_month",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];
export type DataDesign = "flat" | "normalized";

export function buildBusinessQuery(question: BusinessQuestion, design: DataDesign): string {
  const source = design === "flat" ? FLAT_SOURCE : NORMALIZED_SOURCE;
  return `${source}\n${REPORT_SQL[question]}`;
}

export async function answerBusinessQuestion(
  database: DatabaseClient,
  question: BusinessQuestion,
  organizationId: string,
): Promise<DatabaseRow[]> {
  return database.query(buildBusinessQuery(question, "normalized"), [organizationId]);
}

const DESIGN_NOTES = [
  "The flat staging table repeats customer contact details and category names on each row, so edits can leave inconsistent copies.",
  "The demo source deliberately records customer cus-001 in Lahore on two rows and Karachi on later rows; the normalized customer keeps the latest city, so sales_by_city exposes the correction.",
  "The normalized design stores customer, product, and category facts once per company; composite company-scoped foreign keys keep related rows in the same tenant.",
  "Order-item unit_price is intentionally retained as the price charged at the time of sale, rather than replaced by the product's current catalog price.",
];

function canonicalRows(rows: DatabaseRow[]): string {
  return JSON.stringify(
    rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).sort(([left], [right]) => left.localeCompare(right)),
      ),
    ),
  );
}

/**
 * Runs the two designs one after the other, not in parallel: both belong to the
 * same tenant transaction, and one client cannot interleave two statements.
 */
export async function compareDesigns(
  database: DatabaseClient,
  question: BusinessQuestion,
  organizationId: string,
): Promise<{
  flat: DatabaseRow[];
  normalized: DatabaseRow[];
  resultsMatch: boolean;
  designNotes: string[];
}> {
  const flat = await database.query(buildBusinessQuery(question, "flat"), [organizationId]);
  const normalized = await database.query(buildBusinessQuery(question, "normalized"), [organizationId]);

  return {
    flat,
    normalized,
    resultsMatch: canonicalRows(flat) === canonicalRows(normalized),
    designNotes: DESIGN_NOTES,
  };
}
