import { Client } from "pg";
import { env } from "cloudflare:workers";
import type { TenantDatabase } from "./tenant";

export type DatabaseRow = Record<string, unknown>;

/** The only surface a tool query needs, so tests can swap in a fake. */
export interface DatabaseClient {
  query(statement: string, parameters: readonly unknown[]): Promise<DatabaseRow[]>;
}

function isDatabaseRow(value: unknown): value is DatabaseRow {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

export function createDatabase(): TenantDatabase {
  const binding: unknown = env.HYPERDRIVE;
  if (
    typeof binding !== "object" ||
    binding === null ||
    typeof (binding as { connectionString?: unknown }).connectionString !== "string" ||
    (binding as { connectionString: string }).connectionString.length === 0
  ) {
    throw new Error("The HYPERDRIVE binding is not configured.");
  }

  return new HyperdriveDatabase((binding as { connectionString: string }).connectionString);
}
