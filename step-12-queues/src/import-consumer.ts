import { env } from "cloudflare:workers";
import { Client } from "pg";
import { createDatabase } from "./database";
import { forTenant } from "./tenant";
import {
  SELECT_IMPORT_SQL,
  UPDATE_IMPORT_STATUS_SQL,
  INCREMENT_IMPORT_COUNTS_SQL,
  INSERT_IMPORT_ROW_SQL,
  MARK_IMPORT_ROW_DONE_SQL,
  MARK_IMPORT_ROW_FAILED_SQL,
  SELECT_IMPORT_ROW_STATUS_SQL,
  CUSTOMER_BY_ID_SQL,
  PRODUCTS_BY_IDS_SQL,
  INSERT_ORDER_IDEMPOTENT_SQL,
  INSERT_ORDER_ITEM_IDEMPOTENT_SQL,
} from "./sql";

interface ImportRow {
  rowNumber: number;
  customerId: string;
  orderDate: string;
  productId: string;
  quantity: number;
}

interface ImportBatchMessage {
  orgId: string;
  userId: string;
  requestId: string;
  importId: string;
  rows: ImportRow[];
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function hyperdriveConnectionString(tier: "shared" | "enterprise"): string {
  const bindingName = tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE";
  const binding: unknown = (env as unknown as Record<string, unknown>)[bindingName];
  if (
    typeof binding !== "object" ||
    binding === null ||
    typeof (binding as { connectionString?: unknown }).connectionString !== "string"
  ) {
    throw new Error(`The ${bindingName} binding is not configured.`);
  }
  return (binding as { connectionString: string }).connectionString;
}

async function openNeon(orgId: string): Promise<{ client: InstanceType<typeof Client>; tier: "shared" | "enterprise" }> {
  // Resolve the company's tier from D1 (auth database), never from the message.
  const row = await env.DB.prepare("SELECT tier FROM organization WHERE id = ? LIMIT 1")
    .bind(orgId)
    .first<{ tier: string | null }>();
  const tier: "shared" | "enterprise" = row?.tier === "enterprise" ? "enterprise" : "shared";
  const connectionString = hyperdriveConnectionString(tier);
  const client = new Client({ connectionString });
  await client.connect();
  return { client, tier };
}

async function queryNeon(client: InstanceType<typeof Client>, statement: string, parameters: readonly unknown[]): Promise<Record<string, unknown>[]> {
  const result = await client.query(statement, [...parameters]);
  return result.rows as Record<string, unknown>[];
}

async function checkMembership(orgId: string, userId: string): Promise<string | null> {
  // Membership is stored in D1 (Better Auth's database), not in Neon.
  const row = await env.DB.prepare(
    "SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
  )
    .bind(orgId, userId)
    .first<{ role: string }>();
  return row?.role ?? null;
}

async function processOneBatch(message: ImportBatchMessage): Promise<void> {
  const { orgId, userId, importId, rows } = message;
  const { client } = await openNeon(orgId);

  try {
    // 1. Verify the import belongs to this company.
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const importRows = await client.query(
      "SELECT user_id, status FROM imports WHERE import_id = $1 AND org_id = $2",
      [importId, orgId],
    );
    await client.query("COMMIT");

    if (importRows.rows.length === 0) {
      // Unknown import for this company; drop the message.
      return;
    }

    const importStatus = (importRows.rows[0] as { status: string }).status;
    if (importStatus === "refused" || importStatus === "completed" || importStatus === "failed") {
      // Already finished; nothing to do.
      return;
    }

    // 2. Re-check membership/role right before writing.
    const role = await checkMembership(orgId, userId);
    if (!role) {
      // User removed: refuse the import.
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      await client.query(
        "UPDATE imports SET status = 'refused', refused_reason = $1, updated_at = now() WHERE import_id = $2 AND org_id = $3",
        ["Membership revoked during import.", importId, orgId],
      );
      await client.query(
        "UPDATE import_rows SET status = 'failed', failure_reason = $1, updated_at = now() WHERE import_id = $2 AND org_id = $3 AND status = 'pending'",
        ["Membership revoked during import.", importId, orgId],
      );
      // Count failed rows.
      const pendingCount = await client.query(
        "SELECT count(*)::int AS c FROM import_rows WHERE import_id = $1 AND org_id = $2 AND status = 'failed'",
        [importId, orgId],
      );
      const failed = (pendingCount.rows[0] as { c: number }).c ?? 0;
      await client.query(
        "UPDATE imports SET rows_failed = $1, updated_at = now() WHERE import_id = $2 AND org_id = $3",
        [failed, importId, orgId],
      );
      await client.query("COMMIT");
      return;
    }

    // 3. Mark import processing.
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query(
      "UPDATE imports SET status = 'processing', updated_at = now() WHERE import_id = $1 AND org_id = $2",
      [importId, orgId],
    );
    await client.query("COMMIT");

    let doneIncrement = 0;
    let failedIncrement = 0;

    for (const row of rows) {
      // Idempotency: skip if already done.
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const existing = await client.query(
        "SELECT status FROM import_rows WHERE import_id = $1 AND org_id = $2 AND row_number = $3",
        [importId, orgId, row.rowNumber],
      );
      const existingStatus = (existing.rows[0] as { status?: string } | undefined)?.status;
      if (existingStatus === "done") {
        await client.query("COMMIT");
        continue;
      }

      // Validate row.
      let failureReason: string | null = null;
      if (!row.customerId) failureReason = "Missing customer_id.";
      else if (!isIsoDate(row.orderDate)) failureReason = "Invalid order_date; expected YYYY-MM-DD.";
      else if (!row.productId) failureReason = "Missing product_id.";
      else if (!Number.isInteger(row.quantity) || row.quantity < 1) failureReason = "Invalid quantity; expected a positive integer.";

      if (failureReason) {
        await client.query(MARK_IMPORT_ROW_FAILED_SQL, [importId, orgId, row.rowNumber, failureReason]);
        await client.query("COMMIT");
        failedIncrement += 1;
        continue;
      }

      // Validate customer and product exist.
      const customerResult = await client.query(CUSTOMER_BY_ID_SQL, [orgId, row.customerId]);
      if (customerResult.rows.length === 0) {
        await client.query(MARK_IMPORT_ROW_FAILED_SQL, [importId, orgId, row.rowNumber, "Customer not found for this company."]);
        await client.query("COMMIT");
        failedIncrement += 1;
        continue;
      }

      const productResult = await client.query(PRODUCTS_BY_IDS_SQL, [orgId, [row.productId]]);
      if (productResult.rows.length === 0) {
        await client.query(MARK_IMPORT_ROW_FAILED_SQL, [importId, orgId, row.rowNumber, "Product not found for this company."]);
        await client.query("COMMIT");
        failedIncrement += 1;
        continue;
      }
      const unitPrice = String((productResult.rows[0] as { catalog_price: unknown }).catalog_price);

      // Insert order idempotently.
      const orderId = `imp-${importId}-r${row.rowNumber}`;
      const inserted = await client.query(INSERT_ORDER_IDEMPOTENT_SQL, [orgId, orderId, row.customerId, row.orderDate]);
      const alreadyExisted = inserted.rows.length === 0;
      if (!alreadyExisted) {
        await client.query(INSERT_ORDER_ITEM_IDEMPOTENT_SQL, [
          orgId,
          orderId,
          1,
          row.productId,
          row.quantity,
          unitPrice,
        ]);
      }

      await client.query(MARK_IMPORT_ROW_DONE_SQL, [importId, orgId, row.rowNumber, orderId]);
      await client.query("COMMIT");
      doneIncrement += 1;
    }

    // Update counts.
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query(INCREMENT_IMPORT_COUNTS_SQL, [doneIncrement, failedIncrement, importId, orgId]);
    // Check if all rows processed.
    const counts = await client.query(
      "SELECT total_rows, rows_done, rows_failed FROM imports WHERE import_id = $1 AND org_id = $2",
      [importId, orgId],
    );
    const c = counts.rows[0] as { total_rows: number; rows_done: number; rows_failed: number } | undefined;
    if (c && c.rows_done + c.rows_failed >= c.total_rows) {
      await client.query(
        "UPDATE imports SET status = 'completed', updated_at = now() WHERE import_id = $1 AND org_id = $2",
        [importId, orgId],
      );
    }
    await client.query("COMMIT");
  } finally {
    await client.end().catch(() => {});
  }
}

export async function handleImportQueue(batch: MessageBatch<ImportBatchMessage>): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processOneBatch(message.body);
      message.ack();
    } catch (error) {
      console.error({ event: "import_batch_failed", message: String(error) });
      message.retry();
    }
  }
}

export async function handleImportDlq(batch: MessageBatch<ImportBatchMessage>): Promise<void> {
  for (const message of batch.messages) {
    const { orgId, importId, rows } = message.body ?? {};
    if (!orgId || !importId) {
      message.ack();
      continue;
    }
    const { client } = await openNeon(orgId);
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      for (const row of rows ?? []) {
        await client.query(MARK_IMPORT_ROW_FAILED_SQL, [importId, orgId, row.rowNumber, "Exhausted retries (dead-letter queue)."]);
      }
      await client.query(
        "UPDATE imports SET status = CASE WHEN rows_done + rows_failed >= total_rows THEN 'completed' ELSE status END, rows_failed = (SELECT count(*)::int FROM import_rows WHERE import_id = $1 AND org_id = $2 AND status = 'failed'), updated_at = now() WHERE import_id = $1 AND org_id = $2",
        [importId, orgId],
      );
      await client.query("COMMIT");
      message.ack();
    } catch (error) {
      console.error({ event: "dlq_batch_failed", message: String(error) });
      message.ack();
    } finally {
      await client.end().catch(() => {});
    }
  }
}
