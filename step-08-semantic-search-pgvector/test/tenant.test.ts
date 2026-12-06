import { describe, expect, it } from "vitest";
import { forTenant, TenantContextMissingError, type TenantDatabase } from "../src/tenant";
import type { DatabaseClient } from "../src/database";

class RecordingDatabase implements TenantDatabase {
  readonly statements: Array<{ statement: string; parameters: readonly unknown[] }> = [];
  readonly events: string[] = [];

  constructor(private readonly options: { failInWork?: boolean } = {}) {}

  async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    this.events.push("begin");
    const client: DatabaseClient = {
      query: async (statement, parameters) => {
        this.statements.push({ statement, parameters });
        return [];
      },
    };
    try {
      const result = await work(client);
      this.events.push("commit");
      return result;
    } catch (error) {
      this.events.push("rollback");
      throw error;
    }
  }
}

describe("forTenant", () => {
  it("sets the tenant as a transaction-local parameter before the work runs", async () => {
    const database = new RecordingDatabase();
    const result = await forTenant(database, "org-from-token", async (client) => {
      await client.query("SELECT 1", []);
      return "done";
    });

    expect(result).toBe("done");
    expect(database.statements[0].statement).toContain("set_config('app.tenant_id', $1, true)");
    expect(database.statements[0].parameters).toEqual(["org-from-token"]);
    expect(database.events).toEqual(["begin", "commit"]);
  });

  it("rolls the transaction back when the work throws", async () => {
    const database = new RecordingDatabase();
    await expect(
      forTenant(database, "org-from-token", async () => {
        throw new Error("write failed");
      }),
    ).rejects.toThrow("write failed");

    expect(database.events).toEqual(["begin", "rollback"]);
  });

  it("refuses to open a transaction without a company from the token", async () => {
    const database = new RecordingDatabase();
    await expect(forTenant(database, "", async () => "never")).rejects.toBeInstanceOf(
      TenantContextMissingError,
    );
    expect(database.events).toEqual([]);
  });
});
