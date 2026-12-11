import { Client } from "pg";
import { env } from "cloudflare:workers";
import type { TenantDatabase, TenantTier } from "./tenant";

export type DatabaseRow = Record<string, unknown>;

/** The only surface a tool query needs, so tests can swap in a fake. */
export interface DatabaseClient {
  query(statement: string, parameters: readonly unknown[]): Promise<DatabaseRow[]>;
}

function isDatabaseRow(value: unknown): value is DatabaseRow {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The binding name for a tier. Shared companies share one Neon database behind
 * row-level security; an enterprise company talks to its own Neon branch.
 */
export function hyperdriveBindingName(tier: TenantTier): "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE" {
  return tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE";
}

/**
 * Reads the connection string Hyperdrive injects for a tier.
 *
 * Nothing here is a Neon URL: Hyperdrive owns the real credentials, and this
 * Worker only ever sees the pooled, caching-disabled endpoint.
 */
export function resolveConnectionString(tier: TenantTier = "shared", overrideEnv?: any): string {
  const bindingName = hyperdriveBindingName(tier);
  const source = overrideEnv ?? env;
  const binding: unknown = source?.[bindingName];
  if (
    typeof binding !== "object" ||
    binding === null ||
    typeof (binding as { connectionString?: unknown }).connectionString !== "string" ||
    (binding as { connectionString: string }).connectionString.length === 0
  ) {
    throw new Error(`The ${bindingName} binding is not configured.`);
  }

  return (binding as { connectionString: string }).connectionString;
}

/**
 * One Postgres client per tool call, never a module-level pool: Workers forbid
 * I/O across requests, and Hyperdrive already pools the real connections.
 * The client is always closed in `finally`, and a dropped connection is
 * reported through the error listener instead of crashing the request.
 */
class HyperdriveDatabase implements TenantDatabase {
  constructor(private readonly connectionString: string) {}

  async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client = new Client({ connectionString: this.connectionString });

    client.on("error", (error: Error) => {
      // Metadata only: never log rows, SQL text or parameters.
      console.error({ event: "database_client_error", message: error.message });
    });

    await client.connect();
    const database: DatabaseClient = {
      async query(statement, parameters) {
        const result = await client.query(statement, [...parameters]);
        const rows: DatabaseRow[] = [];
        for (const row of result.rows) {
          if (!isDatabaseRow(row)) {
            throw new Error("Postgres returned a row with an unexpected shape.");
          }
          rows.push(row);
        }
        return rows;
      },
    };

    try {
      await client.query("BEGIN");
      const result = await work(database);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error({ event: "database_rollback_failed", message: String(rollbackError) });
      }
      throw error;
    } finally {
      await client.end().catch(() => {
        // The connection may already be gone; nothing useful to add.
      });
    }
  }
}

/**
 * Opens the database for a tier. The tier always comes from the verified
 * tenant context, so a request cannot choose its own database.
 */
export function createDatabase(tier: TenantTier = "shared", overrideEnv?: any): TenantDatabase {
  return new HyperdriveDatabase(resolveConnectionString(tier, overrideEnv));
}
