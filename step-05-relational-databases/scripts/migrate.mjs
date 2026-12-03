import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { Pool } from "@neondatabase/serverless";

const connectionString = process.env.DATABASE_URL;
if (!connectionString?.trim()) {
  throw new Error("DATABASE_URL is required to run the Neon migrations.");
}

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

const pool = new Pool({ connectionString });
let client;
let transactionOpen = false;

try {
  client = await pool.connect();
  await client.query("BEGIN");
  transactionOpen = true;
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('learn-mcp-step-05:migrations', 0))",
  );
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.step05_schema_migrations (
      migration_name text PRIMARY KEY,
      checksum char(64) NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const appliedResult = await client.query(
    "SELECT migration_name, checksum FROM public.step05_schema_migrations",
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
      `INSERT INTO public.step05_schema_migrations (migration_name, checksum)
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
  client?.release();
  await pool.end();
}
