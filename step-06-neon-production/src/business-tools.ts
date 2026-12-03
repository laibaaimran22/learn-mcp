import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  BUSINESS_QUESTIONS,
  answerBusinessQuestion,
  compareDesigns,
  type BusinessQuestion,
} from "./business-queries";
import { createDatabase, type DatabaseClient, type DatabaseRow } from "./database";
import { forTenant, type TenantDatabase } from "./tenant";
import {
  CUSTOMER_BY_ID_SQL,
  INSERT_ORDER_ITEM_SQL,
  INSERT_ORDER_SQL,
  LIST_ORDERS_SQL,
  PRODUCTS_BY_IDS_SQL,
  SCHEMA_COLUMNS_SQL,
  SCHEMA_KEYS_SQL,
  SUMMARY_BY_CUSTOMER_SQL,
  SUMMARY_BY_MONTH_SQL,
  SUMMARY_BY_PRODUCT_SQL,
} from "./sql";

const TABLES = [
  ["staging", "flat_sales"],
  ["staging", "flat_sales_1nf"],
  ["normalization_2nf", "orders_2nf"],
  ["normalization_2nf", "products_2nf"],
  ["normalization_2nf", "order_items_2nf"],
  ["public", "customers"],
  ["public", "categories"],
  ["public", "products"],
  ["public", "orders"],
  ["public", "order_items"],
] as const;

const rowSchema = z.record(z.string(), z.unknown());
const rowsSchema = z.array(rowSchema);
const questionSchema = z.enum(BUSINESS_QUESTIONS);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use an ISO date, YYYY-MM-DD.");

export interface BusinessAuthorization {
  organizationId: string;
}

type AuthorizationResolver = (context: unknown) => BusinessAuthorization;

/** A failure we chose to report to the model, never a raw database error. */
class ToolFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function requireOrganization(
  context: unknown,
  getAuthorizationContext: AuthorizationResolver,
): string {
  const organizationId = getAuthorizationContext(context).organizationId;
  if (typeof organizationId !== "string" || organizationId.trim().length === 0) {
    throw new ToolFailure("TENANT_CONTEXT_MISSING", "The authenticated company context is missing.");
  }
  return organizationId;
}

function toolResult(payload: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

/** Stable code plus a fixed message: never a row, a key or a SQL fragment. */
function toolError(code: string, message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ error: code, message }, null, 2) }],
    structuredContent: { error: code, message },
  };
}

function failureResult(error: unknown, fallbackCode: string, fallbackMessage: string) {
  if (error instanceof ToolFailure) return toolError(error.code, error.message);
  console.error({ event: "tool_failed", code: fallbackCode });
  return toolError(fallbackCode, fallbackMessage);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function toIsoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (isIsoDate(value)) return value;
  return String(value).slice(0, 10);
}

function toBase64Url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): string {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return atob(padded);
}

interface OrderCursor {
  orderDate: string;
  orderId: string;
}

function encodeCursor(orderDate: string, orderId: string): string {
  return toBase64Url(`${orderDate}|${orderId}`);
}

/**
 * A malformed cursor is a caller mistake, not a crash: the model gets
 * INVALID_CURSOR and can start again from the first page.
 */
function decodeCursor(cursor: string): OrderCursor {
  let decoded: string;
  try {
    decoded = fromBase64Url(cursor);
  } catch {
    throw new ToolFailure("INVALID_CURSOR", "The cursor is not valid. Omit it to start from the first page.");
  }

  const separator = decoded.indexOf("|");
  const orderDate = separator === -1 ? "" : decoded.slice(0, separator);
  const orderId = separator === -1 ? "" : decoded.slice(separator + 1);
  // An order id may contain a pipe; only the first one separates the fields,
  // so rebuild anything after it.
  const fullOrderId = decoded.slice(separator + 1);
  if (!isIsoDate(orderDate) || fullOrderId.length === 0 || fullOrderId.length > 200) {
    throw new ToolFailure("INVALID_CURSOR", "The cursor is not valid. Omit it to start from the first page.");
  }

  return { orderDate, orderId: orderId.length > 0 ? fullOrderId : orderId };
}

const SUMMARY_SQL: Record<"month" | "product" | "customer", string> = {
  month: SUMMARY_BY_MONTH_SQL,
  product: SUMMARY_BY_PRODUCT_SQL,
  customer: SUMMARY_BY_CUSTOMER_SQL,
};

export function registerBusinessTools(
  server: McpServer,
  getAuthorizationContext: AuthorizationResolver,
  createDatabaseClient: () => TenantDatabase = createDatabase,
): void {
  server.registerTool(
    "describe_schema",
    {
      description:
        "Describe the fixed Step 06 sales tables, columns, and primary, foreign-key, and unique constraints. Does not return sales rows.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: rowsSchema,
        columns: rowsSchema,
        keys: rowsSchema,
      }),
      annotations: { readOnlyHint: true },
    },
    async (_args, context) => {
      const organizationId = requireOrganization(context, getAuthorizationContext);
      const database = createDatabaseClient();

      try {
        const schema = await forTenant(database, organizationId, async (client) => {
          const columns = await client.query(SCHEMA_COLUMNS_SQL, []);
          const keys = await client.query(SCHEMA_KEYS_SQL, []);
          return { columns, keys };
        });

        return toolResult({
          tables: TABLES.map(([schemaName, name]) => ({ schema: schemaName, name })),
          columns: schema.columns,
          keys: schema.keys,
        });
      } catch (error) {
        return failureResult(error, "SCHEMA_READ_FAILED", "The schema could not be read.");
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      description:
        "Answer one of the ten fixed sales questions for the authenticated company. The server selects a parameterized query; arbitrary SQL is not accepted.",
      inputSchema: z.object({
        question: questionSchema.describe("Choose a supported business question."),
      }),
      outputSchema: z.object({ rows: rowsSchema }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }, context) => {
      const organizationId = requireOrganization(context, getAuthorizationContext);
      const database = createDatabaseClient();

      try {
        const rows = await forTenant(database, organizationId, (client) =>
          answerBusinessQuestion(client as DatabaseClient, question as BusinessQuestion, organizationId),
        );
        return toolResult({ rows });
      } catch (error) {
        return failureResult(error, "QUERY_FAILED", "The question could not be answered.");
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      description:
        "Run the same fixed business question over the tenant's messy staging.flat_sales export and 3NF tables, then compare results and explain design trade-offs.",
      inputSchema: z.object({
        question: questionSchema.describe("Choose a supported business question."),
      }),
      outputSchema: z.object({
        flat: rowsSchema,
        normalized: rowsSchema,
        resultsMatch: z.boolean(),
        designNotes: z.array(z.string()),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }, context) => {
      const organizationId = requireOrganization(context, getAuthorizationContext);
      const database = createDatabaseClient();

      try {
        const comparison = await forTenant(database, organizationId, (client) =>
          compareDesigns(client as DatabaseClient, question as BusinessQuestion, organizationId),
        );
        return toolResult(comparison);
      } catch (error) {
        return failureResult(error, "QUERY_FAILED", "The comparison could not be completed.");
      }
    },
  );

  server.registerTool(
    "list_orders",
    {
      description:
        "List the authenticated company's orders, newest first, with optional date range, customer and product filters. Cursor paginated: pass the returned nextCursor to get the next page. Returns a small page (25 by default), never the whole table.",
      inputSchema: z.object({
        from: isoDateSchema.optional().describe("Earliest order date, inclusive (YYYY-MM-DD)."),
        to: isoDateSchema.optional().describe("Latest order date, inclusive (YYYY-MM-DD)."),
        customerId: z.string().min(1).max(100).optional().describe("Only orders for this customer."),
        productId: z.string().min(1).max(100).optional().describe("Only orders that contain this product."),
        limit: z.number().int().min(1).max(100).default(25).describe("Page size, 1 to 100."),
        cursor: z.string().min(1).max(400).optional().describe("The nextCursor from the previous page."),
      }),
      outputSchema: z.object({
        orders: rowsSchema,
        nextCursor: z.string().nullable(),
        hasMore: z.boolean(),
        returnedCount: z.number(),
        summary: z.string(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ from, to, customerId, productId, limit, cursor }, context) => {
      const organizationId = requireOrganization(context, getAuthorizationContext);

      if (from && to && to < from) {
        return toolError("INVALID_INPUT", "The end date must not be before the start date.");
      }

      let decoded: OrderCursor | null = null;
      if (cursor) {
        try {
          decoded = decodeCursor(cursor);
        } catch (error) {
          return failureResult(error, "INVALID_CURSOR", "The cursor is not valid.");
        }
      }

      const database = createDatabaseClient();
      const pageSize = limit ?? 25;

      try {
        const rows = await forTenant(database, organizationId, (client) =>
          client.query(LIST_ORDERS_SQL, [
            organizationId,
            from ?? null,
            to ?? null,
            customerId ?? null,
            productId ?? null,
            decoded?.orderDate ?? null,
            decoded?.orderId ?? null,
            pageSize + 1,
          ]),
        );

        const hasMore = rows.length > pageSize;
        const page = hasMore ? rows.slice(0, pageSize) : rows;
        const last = page.at(-1);
        const nextCursor =
          hasMore && last
            ? encodeCursor(toIsoDate(last.order_date), String(last.order_id))
            : null;

        return toolResult({
          orders: page,
          nextCursor,
          hasMore,
          returnedCount: page.length,
          summary: page.length === 0
            ? "No orders matched those filters."
            : `Showing ${page.length} order(s)${hasMore ? ", with more available" : ""}.`,
        });
      } catch (error) {
        return failureResult(error, "QUERY_FAILED", "The orders could not be listed.");
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      description:
        "Summarize the authenticated company's sales by month, product or customer, with an optional date range. Returns a bounded top-N list plus the total number of groups, so the model knows when it is truncated.",
      inputSchema: z.object({
        groupBy: z.enum(["month", "product", "customer"]).describe("How to group the totals."),
        from: isoDateSchema.optional().describe("Earliest order date, inclusive (YYYY-MM-DD)."),
        to: isoDateSchema.optional().describe("Latest order date, inclusive (YYYY-MM-DD)."),
        limit: z.number().int().min(1).max(50).default(10).describe("Maximum groups to return."),
      }),
      outputSchema: z.object({
        groupBy: z.string(),
        groups: rowsSchema,
        returnedCount: z.number(),
        totalGroups: z.number(),
        truncated: z.boolean(),
        summary: z.string(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ groupBy, from, to, limit }, context) => {
      const organizationId = requireOrganization(context, getAuthorizationContext);

      if (from && to && to < from) {
        return toolError("INVALID_INPUT", "The end date must not be before the start date.");
      }

      const database = createDatabaseClient();
      const rowLimit = limit ?? 10;

      try {
        const groups = await forTenant(database, organizationId, (client) =>
          client.query(SUMMARY_SQL[groupBy], [organizationId, from ?? null, to ?? null, rowLimit]),
        );

        const totalGroups = groups.length > 0 ? Number(groups[0].total_groups ?? groups.length) : 0;
        const truncated = totalGroups > groups.length;

        return toolResult({
          groupBy,
          groups,
          returnedCount: groups.length,
          totalGroups,
          truncated,
          summary: groups.length === 0
            ? "No sales matched those filters."
            : `Returned ${groups.length} of ${totalGroups} ${groupBy} group(s)${truncated ? " (truncated)" : ""}.`,
        });
      } catch (error) {
        return failureResult(error, "QUERY_FAILED", "The summary could not be built.");
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      description:
        "Create an order for the authenticated company: verifies the customer and every product belong to this company, copies each product's current catalog price into the order line, and writes the order with all its lines in one transaction. Nothing is saved if any check fails.",
      inputSchema: z.object({
        customerId: z.string().min(1).max(100).describe("An existing customer of this company."),
        orderDate: isoDateSchema.describe("Order date (YYYY-MM-DD); at most 30 days in the future."),
        items: z
          .array(
            z.object({
              productId: z.string().min(1).max(100),
              quantity: z.number().int().min(1).max(10_000),
            }),
          )
          .min(1)
          .max(50)
          .describe("One to fifty order lines."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ customerId, orderDate, items }, context) => {
      const organizationId = requireOrganization(context, getAuthorizationContext);

      const uniqueProducts = new Set(items.map((item) => item.productId));
      if (uniqueProducts.size !== items.length) {
        return toolError("INVALID_INPUT", "Each product may appear only once; combine its quantities into one line.");
      }

      const latestAllowed = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      if (orderDate > latestAllowed) {
        return toolError("INVALID_INPUT", "The order date may be at most 30 days in the future.");
      }

      const database = createDatabaseClient();

      try {
        const created = await forTenant(database, organizationId, async (client) => {
          const customer = await client.query(CUSTOMER_BY_ID_SQL, [organizationId, customerId]);
          if (customer.length === 0) {
            // Identical whether the customer is missing or belongs to another company.
            throw new ToolFailure("CUSTOMER_NOT_FOUND", "No customer with that ID exists in this company.");
          }

          const products = await client.query(PRODUCTS_BY_IDS_SQL, [organizationId, [...uniqueProducts]]);
          const priceById = new Map<string, string>();
          for (const product of products) {
            priceById.set(String(product.product_id), String(product.catalog_price));
          }

          const missing = [...uniqueProducts].filter((id) => !priceById.has(id));
          if (missing.length > 0) {
            throw new ToolFailure(
              "PRODUCT_NOT_FOUND",
              `No product with that ID exists in this company: ${missing.join(", ")}.`,
            );
          }

          const orderId = `ord-${crypto.randomUUID()}`;
          await client.query(INSERT_ORDER_SQL, [organizationId, orderId, customerId, orderDate]);

          let lineNumber = 1;
          let total = 0;
          for (const item of items) {
            const unitPrice = priceById.get(item.productId) as string;
            await client.query(INSERT_ORDER_ITEM_SQL, [
              organizationId,
              orderId,
              lineNumber,
              item.productId,
              item.quantity,
              unitPrice,
            ]);
            total += Number(unitPrice) * item.quantity;
            lineNumber += 1;
          }

          return { orderId, orderDate, lineCount: items.length, total: total.toFixed(2) };
        });

        return toolResult(created);
      } catch (error) {
        return failureResult(
          error,
          "ORDER_WRITE_FAILED",
          "The order could not be saved. Nothing was written; check the values and try again.",
        );
      }
    },
  );
}
