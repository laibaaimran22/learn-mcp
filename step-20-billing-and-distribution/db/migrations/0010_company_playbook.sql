-- Step 10: add a per-company playbook column to company_settings.
--
-- The playbook is plain text edited by company admins through the
-- update_company_playbook tool. It is rendered into the per-company skill
-- as quoted data, never as instructions. Neon remains the source of truth.

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS playbook text NOT NULL DEFAULT '';

-- The connector role already holds SELECT/INSERT/UPDATE/DELETE on the table,
-- so no new grants are required for the new column.
