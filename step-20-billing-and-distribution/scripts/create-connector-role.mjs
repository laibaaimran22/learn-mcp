import { Client } from "pg";

/**
 * Creates the least-privilege connector role in SQL (never through the Neon
 * console, which would add neon_superuser and BYPASSRLS) and grants only what
 * the Worker needs. Idempotent: safe to re-run on the dev and production
 * branches.
 *
 * The password comes from CONNECTOR_DB_PASSWORD, or is generated and stored in
 * the git-ignored .dev.vars. It is never printed.
 */
// `--production` targets the production branch and `--enterprise` the
// enterprise branch; the default is step-07-dev. The role is created per
// branch because a Postgres role belongs to one database, not to the project.
const production = process.argv.includes("--production");
const staging = process.argv.includes("--staging");
const enterprise = process.argv.includes("--enterprise");
const ownerUrl = enterprise
  ? process.env.ENTERPRISE_MIGRATION_DATABASE_URL
  : production
    ? process.env.PRODUCTION_MIGRATION_DATABASE_URL
    : staging
      ? process.env.STAGING_MIGRATION_DATABASE_URL
      : process.env.MIGRATION_DATABASE_URL;
if (!ownerUrl?.trim()) {
  throw new Error(
    enterprise
      ? "ENTERPRISE_MIGRATION_DATABASE_URL is required (owner role, enterprise branch)."
      : production
        ? "PRODUCTION_MIGRATION_DATABASE_URL is required (owner role, production branch)."
        : staging
          ? "STAGING_MIGRATION_DATABASE_URL is required (owner role, staging branch)."
          : "MIGRATION_DATABASE_URL is required (owner role, migrations only).",
  );
}

const ROLE = "stockroom_connector";

function generatePassword() {
  // 32 random bytes, base64url, well above Neon's 60-bit entropy rule.
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Buffer.from(bytes).toString("base64url");
}

async function readOrCreatePassword() {
  const existing = process.env.CONNECTOR_DB_PASSWORD?.trim();
  if (existing) return existing;

  const password = generatePassword();
  const { readFile, writeFile } = await import("node:fs/promises");
  const devVars = new URL("../.dev.vars", import.meta.url);
  try {
    const contents = await readFile(devVars, "utf8");
    // Overwrite an empty placeholder: a password that is generated but not
    // stored is lost, and the role would keep a password nobody knows.
    if (/^CONNECTOR_DB_PASSWORD=.*$/m.test(contents)) {
      await writeFile(
        devVars,
        contents.replace(/^CONNECTOR_DB_PASSWORD=.*$/m, `CONNECTOR_DB_PASSWORD=${password}`),
      );
    } else {
      await writeFile(devVars, `${contents.replace(/\s*$/, "")}\nCONNECTOR_DB_PASSWORD=${password}\n`);
    }
  } catch {
    // No .dev.vars: the caller can export CONNECTOR_DB_PASSWORD and re-run.
  }
  return password;
}

const password = await readOrCreatePassword();
const client = new Client({ connectionString: ownerUrl });

try {
  await client.connect();
  await client.query("BEGIN");
  // Transaction-local, so the password never appears in a query log or a file
  // that is committed. CREATE ROLE reads it through current_setting.
  await client.query("SELECT set_config('app.connector_password', $1, true)", [password]);
  await client.query(`
    DO $$
    DECLARE
      new_password text := current_setting('app.connector_password', true);
      database_name text := current_database();
      schema_name text;
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
        EXECUTE format('CREATE ROLE ${ROLE} LOGIN PASSWORD %L NOBYPASSRLS', new_password);
      ELSE
        EXECUTE format('ALTER ROLE ${ROLE} WITH LOGIN PASSWORD %L NOBYPASSRLS', new_password);
      END IF;

      EXECUTE format('GRANT CONNECT ON DATABASE %I TO ${ROLE}', database_name);

      FOREACH schema_name IN ARRAY ARRAY['public', 'staging', 'normalization_2nf']
      LOOP
        -- On a branch that has not been migrated yet the schema does not exist;
        -- re-run this script after the migrations to grant on its tables.
        CONTINUE WHEN NOT EXISTS (
          SELECT 1 FROM pg_namespace WHERE nspname = schema_name
        );
        EXECUTE format('GRANT USAGE ON SCHEMA %I TO ${ROLE}', schema_name);
        EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM ${ROLE}', schema_name);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO ${ROLE}', schema_name);
        EXECUTE format('REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA %I FROM ${ROLE}', schema_name);
        EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM ${ROLE}', schema_name);
        EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA %I FROM PUBLIC', schema_name);
        EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA %I FROM ${ROLE}', schema_name);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ROLE}', schema_name);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC', schema_name);
      END LOOP;

      IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'step06_schema_migrations'
      ) THEN
        EXECUTE 'REVOKE ALL ON TABLE public.step06_schema_migrations FROM ${ROLE}';
      END IF;
    END $$;
  `);

  const role = await client.query(
    "SELECT rolbypassrls, rolcanlogin, rolsuper FROM pg_roles WHERE rolname = $1",
    [ROLE],
  );
  await client.query("COMMIT");
  console.log(
    `Connector role ready: bypassrls=${role.rows[0].rolbypassrls}, login=${role.rows[0].rolcanlogin}, super=${role.rows[0].rolsuper}.`,
  );
  console.log("Password kept in CONNECTOR_DB_PASSWORD (git-ignored .dev.vars); never printed.");
} catch (error) {
  try {
    await client.query("ROLLBACK");
  } catch {
    // The transaction may already be aborted.
  }
  throw error;
} finally {
  await client.end().catch(() => {});
}
