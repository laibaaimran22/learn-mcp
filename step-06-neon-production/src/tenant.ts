import type { DatabaseClient } from "./database";

/**
 * Anything a tool may run queries through. The Worker implementation opens a
 * pooled Postgres transaction; tests supply an in-memory recorder.
 */
export interface TenantDatabase {
  transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T>;
}

export class TenantContextMissingError extends Error {
  readonly code = "TENANT_CONTEXT_MISSING";

  constructor() {
    super("The authenticated company context is missing.");
  }
}

/**
 * Runs `work` inside one transaction whose tenant is the company from the
 * verified token, never from tool arguments.
 *
 * `set_config(..., true)` makes the setting transaction-local, so a pooled
 * connection cannot carry one company's tenant into the next request
 * (book lesson 19.9). Every row-level security policy reads this setting.
 */
export async function forTenant<T>(
  database: TenantDatabase,
  organizationId: string,
  work: (client: DatabaseClient) => Promise<T>,
): Promise<T> {
  if (typeof organizationId !== "string" || organizationId.trim().length === 0) {
    throw new TenantContextMissingError();
  }

  return database.transaction(async (client) => {
    // Parameter, not string interpolation, and local to this transaction.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [organizationId]);
    return work(client);
  });
}
