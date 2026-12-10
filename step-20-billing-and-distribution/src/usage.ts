import { DurableObject } from "cloudflare:workers";

interface UsageRow {
  period: string;
  count: number;
}

export class UsageCounter extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS usage (period TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0)",
      );
    });
  }

  async tryIncrement(period: string, limit: number): Promise<{ allowed: boolean; count: number; limit: number }> {
    const rows = this.ctx.storage.sql
      .exec("SELECT count FROM usage WHERE period = ?", period)
      .toArray() as { count: number }[];
    const current = rows[0]?.count ?? 0;
    if (current >= limit) {
      return { allowed: false, count: current, limit };
    }
    const next = current + 1;
    this.ctx.storage.sql.exec(
      "INSERT INTO usage (period, count) VALUES (?, ?) ON CONFLICT(period) DO UPDATE SET count = ?",
      period,
      next,
      next,
    );
    return { allowed: true, count: next, limit };
  }

  async getCount(period: string): Promise<number> {
    const rows = this.ctx.storage.sql
      .exec("SELECT count FROM usage WHERE period = ?", period)
      .toArray() as { count: number }[];
    return rows[0]?.count ?? 0;
  }

  async reset(period: string): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM usage WHERE period = ?", period);
  }
}