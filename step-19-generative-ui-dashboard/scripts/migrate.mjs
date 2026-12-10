import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { Client } from "pg";

/**
 * Applies the numbered SQL migrations with the owner role. The Worker never
 * runs this script and never holds this connection string.
 *
 * FORCE ROW LEVEL SECURITY applies the policies to the owner too, so the
 * transaction carries a tenant from the start: any migration that touches
 * business rows would otherwise silently see (and write) nothing.
 */
// `--production` targets the production branch and `--enterprise` the
// enterprise branch; the default is step-07-dev.
const production = process.argv.includes("--production");
const staging = process.argv.includes("--staging");
const enterprise = process.argv.includes("--enterprise");
const connectionString = enterprise
  ? process.env.ENTERPRISE_MIGRATION_DATABASE_URL
  : production
    ? process.env.PRODUCTION_MIGRATION_DATABASE_URL
    : staging
      ? process.env.STAGING_MIGRATION_DATABASE_URL
      : process.env.MIGRATION_DATABASE_URL;
if (!connectionString?.trim()) {
  throw new Error(
    enterprise
      ? "ENTERPRISE_MIGRATION_DATABASE_URL is required to migrate the enterprise branch."
      : production
        ? "PRODUCTION_MIGRATION_DATABASE_URL is required to migrate the production branch."
        : staging
          ? "STAGING_MIGRATION_DATABASE_URL is required to migrate the staging branch."
          : "MIGRATION_DATABASE_URL is required to run the Neon migrations.",
  );
}

const MIGRATION_TENANT = "demo-stockroom";

const migrationDirectory = new URL("../db/migrations/", import.meta.url);
const entries = await readdir(migrationDirectory, { withFileTypes: true });
const sqlFiles = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".sql"));
if (sqlFiles.some((entry) => !/^\d{4}_[a-z0-9_]+\.sql$/.test(entry.name))) {
  throw new Error("SQL migrations must be named with a four-digit sequence and lowercase description.");
}
const migrations = sqlFiles.map((entry) => entry.name).sort();

if (migrations.length === 0) {
  throw new Error("No numbered SQL migration files were found.");
}

const client = new Client({ connectionString });
let connected = false;
let transactionOpen = false;

try {
  await client.connect();
  connected = true;
  await client.query("BEGIN");
  transactionOpen = true;
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('learn-mcp-step-08:migrations', 0))",
  );
  // Transaction-local tenant for anything a migration reads or writes.
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [MIGRATION_TENANT]);
  // The ledger keeps Step 06's table name on purpose: the step-07 branch is
  // cloned from step-06, where all six migrations are already recorded under
  // it. A new name would make this script re-run 0001-0006 on a branch that
  // already has them, and every CREATE would fail.
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.step06_schema_migrations (
      migration_name text PRIMARY KEY,
      checksum char(64) NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const appliedResult = await client.query(
    "SELECT migration_name, checksum FROM public.step06_schema_migrations",
  );
  const applied = new Map(
    appliedResult.rows.map((row) => [row.migration_name, row.checksum.trim()]),
  );
  const available = new Set(migrations);

  for (const migrationName of applied.keys()) {
    if (!available.has(migrationName)) {
      throw new Error(`Applied migration ${migrationName} is missing from db/migrations.`);
    }
  }

  for (const migrationName of migrations) {
    const sql = await readFile(new URL(migrationName, migrationDirectory), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const existingChecksum = applied.get(migrationName);

    if (existingChecksum !== undefined) {
      if (existingChecksum !== checksum) {
        throw new Error(`Applied migration ${migrationName} has changed; add a new migration instead.`);
      }
      continue;
    }

    await client.query(sql);
    await client.query(
      `INSERT INTO public.step06_schema_migrations (migration_name, checksum)
       VALUES ($1, $2)`,
      [migrationName, checksum],
    );
    console.log(`Applied ${migrationName}`);
  }

  await client.query("COMMIT");
  transactionOpen = false;
} catch (error) {
  if (transactionOpen) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Could not roll back the migration transaction.", rollbackError);
    }
  }
  throw error;
} finally {
  if (connected) await client.end().catch(() => {});
}
