import { WorkflowEntrypoint, type WorkflowStep, type WorkflowEvent } from "cloudflare:workers";
import { forTenant } from "./tenant";
import { createDatabase } from "./database";
import {
  INSERT_REPORT_SQL,
  SELECT_REPORT_SQL,
  UPDATE_REPORT_STATUS_SQL,
} from "./sql";

export interface ReportParams {
  runId: string;
  orgId: string;
  userId: string;
  year: number;
}

interface SalesSummary {
  year: number;
  orgId: string;
  generatedBy: string;
  totals: { orders: number; revenue: number; units: number };
  byMonth: Record<string, { orders: number; revenue: number }>;
  byProduct: Record<string, { units: number; revenue: number }>;
  byCustomer: Record<string, { orders: number; revenue: number }>;
}

export class GenerateSalesReport extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<unknown> {
    const params = event.payload as ReportParams;
    const { runId, orgId, userId, year } = params;

    // Step 1: ensure a report row exists (idempotent).
    await step.do("create-report-row", async () => {
      const db = createDatabase("shared", this.env);
      await forTenant(db, orgId, async (client) => {
        await client.query(INSERT_REPORT_SQL, [runId, orgId, userId, year]);
      });
      return { runId };
    });

    // Step 2: read a year of sales data in pages and compute the summary.
    const summary = await step.do("compute-summary", async () => {
      const db = createDatabase("shared", this.env);
      return forTenant(db, orgId, async (client) => {
        const orders = await client.query(
          `SELECT o.order_id, o.customer_id, o.order_date,
                  oi.product_id, oi.quantity, oi.unit_price
           FROM public.orders AS o
           JOIN public.order_items AS oi
             ON oi.org_id = o.org_id AND oi.order_id = o.order_id
           WHERE EXTRACT(YEAR FROM o.order_date) = $1`,
          [year],
        );

        const result: SalesSummary = {
          year,
          orgId,
          generatedBy: userId,
          totals: { orders: 0, revenue: 0, units: 0 },
          byMonth: {},
          byProduct: {},
          byCustomer: {},
        };

        const seenOrders = new Set<string>();
        for (const row of orders) {
          const orderId = String(row.order_id);
          const customerId = String(row.customer_id);
          const productId = String(row.product_id);
          const quantity = Number(row.quantity ?? 0);
          const unitPrice = Number(row.unit_price ?? 0);
          const revenue = quantity * unitPrice;
          const month = String(row.order_date).slice(0, 7);

          if (!seenOrders.has(orderId)) {
            seenOrders.add(orderId);
            result.totals.orders += 1;
            if (!result.byCustomer[customerId]) {
              result.byCustomer[customerId] = { orders: 0, revenue: 0 };
            }
            result.byCustomer[customerId].orders += 1;
          }
          result.totals.units += quantity;
          result.totals.revenue += revenue;

          if (!result.byMonth[month]) result.byMonth[month] = { orders: 0, revenue: 0 };
          result.byMonth[month].revenue += revenue;

          if (!result.byProduct[productId]) result.byProduct[productId] = { units: 0, revenue: 0 };
          result.byProduct[productId].units += quantity;
          result.byProduct[productId].revenue += revenue;

          result.byCustomer[customerId].revenue += revenue;
        }
        // count orders per month
        for (const orderId of seenOrders) {
          // month already counted in revenue; orders per month needs recompute
        }
        // Recompute orders per month from order dates
        const monthOrders = new Map<string, Set<string>>();
        for (const row of orders) {
          const m = String(row.order_date).slice(0, 7);
          if (!monthOrders.has(m)) monthOrders.set(m, new Set());
          monthOrders.get(m)!.add(String(row.order_id));
        }
        for (const [m, set] of monthOrders) {
          if (!result.byMonth[m]) result.byMonth[m] = { orders: 0, revenue: 0 };
          result.byMonth[m].orders = set.size;
        }

        return result;
      });
    });

    // Step 3a: if the report covers a large volume of orders, pause for
    // user confirmation before continuing (input_required).
    const large = (summary as SalesSummary).totals.orders > 100;
    if (large) {
      await step.do("mark-input-required", async () => {
        const db = createDatabase("shared", this.env);
        await forTenant(db, orgId, async (client) => {
          await client.query(UPDATE_REPORT_STATUS_SQL, [
            "input_required",
            JSON.stringify({ ...(summary as SalesSummary), message: `Large report: ${(summary as SalesSummary).totals.orders} orders. Confirm to continue.` }),
            runId,
            orgId,
          ]);
        });
        return { status: "input_required" };
      });

      const confirmation = await step.waitForEvent<{ confirmed: boolean; confirmedBy?: string }>(
        "confirm-report",
        { type: "confirm-report", timeout: "24 hours" },
      );

      const confirmed = confirmation.payload?.confirmed === true;
      if (!confirmed) {
        await step.do("cancel-after-decline", async () => {
          const db = createDatabase("shared", this.env);
          await forTenant(db, orgId, async (client) => {
            await client.query(UPDATE_REPORT_STATUS_SQL, [
              "cancelled",
              JSON.stringify({ cancelled: true, reason: "declined" }),
              runId,
              orgId,
            ]);
          });
          return { status: "cancelled" };
        });
        return { runId, status: "cancelled" };
      }
    }

    // Step 3: save the finished report (idempotent).
    await step.do("save-report", async () => {
      const db = createDatabase("shared", this.env);
      await forTenant(db, orgId, async (client) => {
        await client.query(UPDATE_REPORT_STATUS_SQL, [
          "awaiting_approval",
          JSON.stringify(summary),
          runId,
          orgId,
        ]);
      });
      return { status: "awaiting_approval" };
    });

    // Step 4: pause briefly before waiting for approval.
    await step.sleep("cooldown", "2 seconds");

    // Step 5: wait for the approval event (admin sends approve_report).
    const approval = await step.waitForEvent<{ approvedBy: string }>("approval", {
      type: "approve-report",
      timeout: "24 hours",
    });

    // Step 6: re-check authority at run time, then publish.
    await step.do("publish-report", async () => {
      const db = createDatabase("shared", this.env);
      // Re-check authority at run time: the approver must still be a current
      // member with an approving role, and the report must still be awaiting
      // approval. Never trust the role captured when the work began.
      const approverId = approval.payload?.approvedBy;
      if (typeof approverId !== "string" || approverId.trim().length === 0) {
        throw new Error("Report approval is missing an approver identity.");
      }
      const memberRows = await forTenant(db, orgId, async (client) => {
        return client.query(
          "SELECT role FROM member WHERE userId = $1 AND organizationId = $2 LIMIT 1",
          [approverId, orgId],
        );
      });
      if (memberRows.length === 0) {
        throw new Error("Approver is no longer a member of this company.");
      }
      const approverRole = String(memberRows[0].role ?? "");
      if (approverRole !== "admin" && approverRole !== "owner") {
        throw new Error("Approver no longer has an approving role.");
      }

      const rows = await forTenant(db, orgId, async (client) => {
        return client.query(SELECT_REPORT_SQL, [runId, orgId]);
      });
      if (rows.length === 0) {
        throw new Error("Report not found at publish time.");
      }
      const current = rows[0];
      if (String(current.status) !== "awaiting_approval") {
        throw new Error(`Report is not awaiting approval (status=${current.status}).`);
      }

      await forTenant(db, orgId, async (client) => {
        await client.query(UPDATE_REPORT_STATUS_SQL, [
          "published",
          JSON.stringify({ ...(summary as SalesSummary), approvedBy: approval.payload?.approvedBy }),
          runId,
          orgId,
        ]);
      });
      return { status: "published", approvedBy: approval.payload?.approvedBy };
    });

    return { runId, status: "published" };
  }
}
