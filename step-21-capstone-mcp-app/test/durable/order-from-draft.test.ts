import { describe, expect, it } from "vitest";
import { createOrderFromDraft } from "../../src/business-tools";
import { RecordingDatabase } from "../company-harness";

const draft = {
  customerId: "cust-1",
  orderDate: "2026-12-05",
  items: [{ productId: "prod-1", quantity: 2 }],
};

describe("createOrderFromDraft", () => {
  it("writes the order and one line per product when the order is new", async () => {
    const database = new RecordingDatabase([
      [{ supplier_id: "cust-1" }],
      [{ product_id: "prod-1", catalog_price: "12.50" }],
      [{ order_id: "ord-draft-abc" }],
    ]);

    const result = await createOrderFromDraft(database, "company-a", draft, "ord-draft-abc");

    expect(result.status).toBe("submitted");
    expect(result.orderId).toBe("ord-draft-abc");
    expect(result.lineCount).toBe(1);
    expect(result.total).toBe("25.00");
    expect(database.queries.filter((q) => q.statement.includes("INSERT INTO public.purchase_orders"))).toHaveLength(1);
    expect(database.queries.filter((q) => q.statement.includes("INSERT INTO public.purchase_order_items"))).toHaveLength(1);

    const orderCall = database.queries.find((q) => q.statement.includes("INSERT INTO public.purchase_orders"));
    expect(orderCall?.parameters).toEqual(["company-a", "ord-draft-abc", "cust-1", "2026-12-05"]);
  });

  it("reports already_submitted and writes no lines when the order exists", async () => {
    const database = new RecordingDatabase([
      [{ supplier_id: "cust-1" }],
      [{ product_id: "prod-1", catalog_price: "12.50" }],
      [], // ON CONFLICT (org_id, order_id) DO NOTHING returned no row
    ]);

    const result = await createOrderFromDraft(database, "company-a", draft, "ord-draft-abc");

    expect(result.status).toBe("already_submitted");
    expect(database.queries.filter((q) => q.statement.includes("INSERT INTO public.purchase_order_items"))).toHaveLength(0);
  });

  it("refuses an unknown customer before writing anything", async () => {
    const database = new RecordingDatabase([[]]);

    await expect(createOrderFromDraft(database, "company-a", draft, "ord-draft-abc")).rejects.toThrow(
      "No customer with that ID exists in this company.",
    );
    expect(database.queries.filter((q) => q.statement.includes("INSERT INTO public.purchase_orders"))).toHaveLength(0);
  });

  it("refuses an unknown product before writing anything", async () => {
    const database = new RecordingDatabase([[{ supplier_id: "cust-1" }], []]);

    await expect(createOrderFromDraft(database, "company-a", draft, "ord-draft-abc")).rejects.toThrow(
      "No product with that ID exists in this company: prod-1.",
    );
    expect(database.queries.filter((q) => q.statement.includes("INSERT INTO public.purchase_orders"))).toHaveLength(0);
  });
});
