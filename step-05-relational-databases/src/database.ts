import { neon } from "@neondatabase/serverless";
import { env } from "cloudflare:workers";

export type DatabaseRow = Record<string, unknown>;

export interface DatabaseClient {
  query(statement: string, parameters: readonly string[]): Promise<DatabaseRow[]>;
}

function isDatabaseRow(value: unknown): value is DatabaseRow {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createDatabase(): DatabaseClient {
  const connectionString = env.DATABASE_URL;
  if (!connectionString?.trim()) {
    throw new Error("DATABASE_URL is not configured. Set it as a Worker secret.");
  }

  const sql = neon(connectionString);
  return {
    async query(statement, parameters) {
      const result: unknown = await sql.query(statement, [...parameters]);
      if (!Array.isArray(result)) {
        throw new Error("Neon returned an unexpected query result.");
      }

      const rows: DatabaseRow[] = [];
      for (const row of result) {
        if (!isDatabaseRow(row)) {
          throw new Error("Neon returned a row with an unexpected shape.");
        }
        rows.push(row);
      }
      return rows;
    },
  };
}
