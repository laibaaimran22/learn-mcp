import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/index";
import type { DatabaseClient, DatabaseRow } from "../src/database";
import type { TenantDatabase } from "../src/tenant";
import { INSERT_REPORT_SQL, SELECT_REPORT_SQL, UPDATE_REPORT_STATUS_SQL, LIST_REPORTS_SQL } from "../src/sql";

interface ReportRow {
  report_id: string;
  org_id: string;
  user_id: string;
  year: number;
  status: string;
  summary: string | null;
  created_at: string;
  updated_at: string;
}

class FixtureTaskDatabase implements TenantDatabase {
  readonly reports = new Map<string, ReportRow>();
  private currentOrg = "";

  async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client: DatabaseClient = {
      query: async (statement, parameters) => {
        if (statement.includes("set_config")) {
          this.currentOrg = String(parameters[0] ?? "");
          return [];
        }
        if (statement.trim().startsWith("INSERT INTO public.reports")) {
          const [reportId, orgId, userId, year] = parameters as [string, string, string, number];
          if (!this.reports.has(`${orgId}:${reportId}`)) {
            const now = new Date().toISOString();
            this.reports.set(`${orgId}:${reportId}`, {
              report_id: reportId,
              org_id: orgId,
              user_id: userId,
              year,
              status: "running",
              summary: null,
              created_at: now,
              updated_at: now,
            });
          }
          return [];
        }
        if (statement.includes("FROM public.reports") && statement.includes("WHERE report_id")) {
          const [reportId, orgId] = parameters as [string, string];
          const row = this.reports.get(`${orgId}:${reportId}`);
          return row ? [row as unknown as DatabaseRow] : [];
        }
        if (statement.includes("FROM public.reports") && statement.includes("WHERE org_id")) {
          const [orgId] = parameters as [string];
          return [...this.reports.values()]
            .filter((r) => r.org_id === orgId)
            .map((r) => r as unknown as DatabaseRow);
        }
        if (statement.trim().startsWith("UPDATE public.reports")) {
          const [status, summary, reportId, orgId] = parameters as [string, string, string, string];
          const row = this.reports.get(`${orgId}:${reportId}`);
          if (row) {
            row.status = status;
            row.summary = summary;
            row.updated_at = new Date().toISOString();
          }
          return [];
        }
        return [];
      },
    };
    return work(client);
  }
}

function tenantContext(orgId: string, userId: string) {
  return {
    http: {
      authInfo: {
        extra: {
          authorizationContext: { organizationId: orgId, userId, role: "admin", tier: "shared" },
        },
      },
    },
  };
}

async function callTaskMethod(
  method: string,
  params: Record<string, unknown>,
  orgId: string,
  userId: string,
  db: FixtureTaskDatabase,
) {
  const server = createServer({ createDatabase: () => db, workflow: null });
  const handler = (server as unknown as { server: { _requestHandlers: Map<string, (req: unknown, ctx: unknown) => Promise<unknown>> } }).server._requestHandlers.get(method);
  if (!handler) throw new Error(`no handler for ${method}`);
  return handler({ method, params }, tenantContext(orgId, userId));
}

describe("Step 14 tasks handlers", () => {
  it("tasks/get returns not-found for a foreign company's task (no existence leak)", async () => {
    const db = new FixtureTaskDatabase();
    const reportId = `r-${crypto.randomUUID()}`;
    // seed for company-a
    await db.transaction(async (client) => {
      await client.query(INSERT_REPORT_SQL, [reportId, "company-a", "user-a", 2025]);
    });

    await expect(callTaskMethod("tasks/get", { taskId: reportId }, "company-b", "user-b", db)).rejects.toThrow(/not found/i);
  });

  it("tasks/cancel refuses a foreign company's task", async () => {
    const db = new FixtureTaskDatabase();
    const reportId = `r-${crypto.randomUUID()}`;
    await db.transaction(async (client) => {
      await client.query(INSERT_REPORT_SQL, [reportId, "company-a", "user-a", 2025]);
    });

    await expect(callTaskMethod("tasks/cancel", { taskId: reportId }, "company-b", "user-b", db)).rejects.toThrow(/not found/i);
  });

  it("tasks/get returns the task for its own company", async () => {
    const db = new FixtureTaskDatabase();
    const reportId = `r-${crypto.randomUUID()}`;
    await db.transaction(async (client) => {
      await client.query(INSERT_REPORT_SQL, [reportId, "company-a", "user-a", 2025]);
    });

    const result = (await callTaskMethod("tasks/get", { taskId: reportId }, "company-a", "user-a", db)) as { task: { taskId: string; status: string } };
    expect(result.task.taskId).toBe(reportId);
    expect(result.task.status).toBe("working");
  });

  it("tasks/cancel cancels an own task", async () => {
    const db = new FixtureTaskDatabase();
    const reportId = `r-${crypto.randomUUID()}`;
    await db.transaction(async (client) => {
      await client.query(INSERT_REPORT_SQL, [reportId, "company-a", "user-a", 2025]);
    });

    const result = (await callTaskMethod("tasks/cancel", { taskId: reportId }, "company-a", "user-a", db)) as Record<string, unknown>;
    expect(result).toEqual({});
    const row = db.reports.get(`company-a:${reportId}`);
    expect(row?.status).toBe("cancelled");
  });

  it("tasks/list only returns the caller's company tasks", async () => {
    const db = new FixtureTaskDatabase();
    const a = `r-${crypto.randomUUID()}`;
    const b = `r-${crypto.randomUUID()}`;
    await db.transaction(async (client) => {
      await client.query(INSERT_REPORT_SQL, [a, "company-a", "user-a", 2025]);
      await client.query(INSERT_REPORT_SQL, [b, "company-b", "user-b", 2025]);
    });

    const result = (await callTaskMethod("tasks/list", {}, "company-a", "user-a", db)) as { tasks: Array<{ taskId: string }> };
    expect(result.tasks.map((t) => t.taskId)).toEqual([a]);
  });

  it("tasks/update refuses a task that is not awaiting input", async () => {
    const db = new FixtureTaskDatabase();
    const reportId = `r-${crypto.randomUUID()}`;
    await db.transaction(async (client) => {
      await client.query(INSERT_REPORT_SQL, [reportId, "company-a", "user-a", 2025]);
    });

    await expect(callTaskMethod("tasks/update", { taskId: reportId, inputResponses: { confirmed: true } }, "company-a", "user-a", db)).rejects.toThrow(/not awaiting input/i);
  });

  it("tasks/update cancels when the user has been removed", async () => {
    const db = new FixtureTaskDatabase();
    const reportId = `r-${crypto.randomUUID()}`;
    await db.transaction(async (client) => {
      await client.query(INSERT_REPORT_SQL, [reportId, "company-a", "user-a", 2025]);
    });
    // mark as input_required
    await db.transaction(async (client) => {
      await client.query(UPDATE_REPORT_STATUS_SQL, ["input_required", JSON.stringify({}), reportId, "company-a"]);
    });

    const result = (await callTaskMethod("tasks/update", { taskId: reportId, inputResponses: { confirmed: true } }, "company-a", "user-removed", db)) as Record<string, unknown>;
    expect(result).toEqual({});
    const row = db.reports.get(`company-a:${reportId}`);
    expect(row?.status).toBe("cancelled");
  });
});