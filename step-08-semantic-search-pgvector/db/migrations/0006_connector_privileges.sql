-- Step 06: the connector role's privileges.
--
-- Run `npm run db:role` first: the role and its password are created by that
-- script, because a password must never be committed to a migration.
--
-- The connector can read and write business rows but cannot change the schema,
-- truncate a table (row-level security does not apply to TRUNCATE), run a
-- function in our schemas, or touch the migration ledger.

DO $$
DECLARE
  database_name text := current_database();
  schema_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    RAISE EXCEPTION 'Role stockroom_connector is missing. Run npm run db:role first.';
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO stockroom_connector', database_name);

  FOREACH schema_name IN ARRAY ARRAY['public', 'staging', 'normalization_2nf']
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO stockroom_connector', schema_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM stockroom_connector', schema_name);
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO stockroom_connector',
      schema_name
    );
    EXECUTE format(
      'REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA %I FROM stockroom_connector',
      schema_name
    );
    EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM stockroom_connector', schema_name);
    EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA %I FROM PUBLIC', schema_name);
    EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA %I FROM stockroom_connector', schema_name);
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stockroom_connector',
      schema_name
    );
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
      schema_name
    );
  END LOOP;

  EXECUTE 'REVOKE ALL ON TABLE public.step06_schema_migrations FROM stockroom_connector';
END $$;
