import { beforeEach, describe, expect, it } from "vitest";
import type { ServerContext } from "@modelcontextprotocol/server";
import { callCompanyTool, RecordingDatabase } from "../company-harness";
import type { DatabaseClient } from "../../src/database";
import type { TenantDatabase } from "../../src/tenant";
import { createSkillSource } from "../../src/skills";

// The skill source reads company settings through the database factory. In a
// unit test there is no real Neon, so we pass a tiny fake that answers from a
// per-company map. This is exactly the seam `createSkillSource` exposes.
let rowsByOrg: Record<string, Record<string, unknown>> = {};

function fakeDatabase(): TenantDatabase {
  return {
    async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
      return work({
        async query(statement: string, parameters: readonly unknown[]) {
          // The tenant handshake is not a data read.
          if (statement.includes("set_config")) return [];
          const orgId = String(parameters[0]);
          const row = rowsByOrg[orgId];
          return row ? [row] : [];
        },
      });
    },
  };
}

const source = createSkillSource(() => fakeDatabase());

/**
 * Builds the shape the skills extension passes as `ctx`: the verified auth
 * context lives on `http.authInfo.extra.authorizationContext`, never in tool
 * arguments.
 */
function authContext(organizationId: string, role = "member", tier = "shared"): ServerContext {
  return {
    http: {
      authInfo: {
        extra: {
          authorizationContext: {
            userId: `user-${organizationId}`,
            organizationId,
            role,
            tier,
          },
        },
      },
    },
  } as unknown as ServerContext;
}

/** Pulls the `digest` out of a skill's first resource entry, or undefined. */
function firstDigest(skill: { resources?: unknown } | undefined): string | undefined {
  const resources = skill?.resources;
  if (!Array.isArray(resources) || resources.length === 0) return undefined;
  const first: unknown = resources[0];
  return typeof first === "object" && first !== null && "digest" in first
    ? String((first as { digest: unknown }).digest)
    : undefined;
}

const SHARED_URI = "skill://monthly-sales-review/SKILL.md";
const PLAYBOOK_A = "skill://company-playbook/company-a/SKILL.md";
const PLAYBOOK_B = "skill://company-playbook/company-b/SKILL.md";

describe("Step 10 skills tenant isolation", () => {
  beforeEach(() => {
    rowsByOrg = {};
  });

  it("lists only the shared skill when there is no verified company", async () => {
    const result = await source.list({}, {} as ServerContext);
    expect(result.skills.map((skill) => skill.uri)).toEqual([SHARED_URI]);
  }, 20000);

  it("lists each company only its own playbook skill", async () => {
    rowsByOrg["company-a"] = { playbook: "A targets", currency: "USD", fiscal_year_start: 1, sales_threshold: 0 };
    rowsByOrg["company-b"] = { playbook: "B targets", currency: "EUR", fiscal_year_start: 4, sales_threshold: 500 };

    const a = await source.list({}, authContext("company-a"));
    const urisA = a.skills.map((skill) => skill.uri);
    expect(urisA).toContain(SHARED_URI);
    expect(urisA).toContain(PLAYBOOK_A);
    expect(urisA).not.toContain(PLAYBOOK_B);

    const b = await source.list({}, authContext("company-b"));
    const urisB = b.skills.map((skill) => skill.uri);
    expect(urisB).toContain(PLAYBOOK_B);
    expect(urisB).not.toContain(PLAYBOOK_A);
  }, 20000);

  it("refuses to get or read another company's playbook uri", async () => {
    rowsByOrg["company-a"] = { playbook: "A secret targets", currency: "USD", fiscal_year_start: 1, sales_threshold: 0 };
    rowsByOrg["company-b"] = { playbook: "B targets", currency: "EUR", fiscal_year_start: 4, sales_threshold: 500 };

    await expect(source.get(PLAYBOOK_A, authContext("company-b"))).resolves.toBeUndefined();
    await expect(source.read(PLAYBOOK_A, authContext("company-b"))).resolves.toBeUndefined();
  }, 20000);

  it("serves each company its own playbook text and never the other's", async () => {
    rowsByOrg["company-a"] = { playbook: "A secret targets", currency: "USD", fiscal_year_start: 1, sales_threshold: 0 };
    rowsByOrg["company-b"] = { playbook: "B targets", currency: "EUR", fiscal_year_start: 4, sales_threshold: 500 };

    const readA = await source.read(PLAYBOOK_A, authContext("company-a"));
    const text = readA && "text" in readA ? readA.text : "";
    expect(text).toContain("A secret targets");
    expect(text).not.toContain("B targets");
  }, 20000);

  it("changes the playbook digest when the company settings change", async () => {
    rowsByOrg["company-a"] = { playbook: "v1", currency: "USD", fiscal_year_start: 1, sales_threshold: 0 };
    const before = await source.get(PLAYBOOK_A, authContext("company-a"));

    rowsByOrg["company-a"] = { playbook: "v2", currency: "USD", fiscal_year_start: 1, sales_threshold: 0 };
    const after = await source.get(PLAYBOOK_A, authContext("company-a"));

    const digestBefore = firstDigest(before);
    const digestAfter = firstDigest(after);
    expect(digestBefore).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(digestAfter).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(digestAfter).not.toBe(digestBefore);
  }, 20000);
});

describe("Step 10 update_company_playbook permissions", () => {
  it("denies a normal member before any database work happens", async () => {
    const { payload, database } = await callCompanyTool(
      "update_company_playbook",
      { playbook: "Q4 revenue target $500k" },
      { role: "member" },
    );

    expect(payload).toEqual({
      error: "FORBIDDEN",
      message: "Only company admins can update the playbook.",
    });
    expect(database.calls).toHaveLength(0);
  }, 20000);

  it("lets an admin store the playbook for the verified company only", async () => {
    const database = new RecordingDatabase([
      [{ playbook: "Q4 revenue target $500k", currency: "USD", fiscal_year_start: 1, sales_threshold: 0 }],
    ]);

    const { payload, database: used } = await callCompanyTool(
      "update_company_playbook",
      { playbook: "Q4 revenue target $500k" },
      { role: "admin", organizationId: "company-a", database },
    );

    expect(payload.playbook).toBe("Q4 revenue target $500k");
    const upsert = used.queries.at(-1);
    expect(upsert?.statement).toContain("INSERT INTO public.company_settings");
    // The company comes from the verified token, not a tool argument.
    expect(upsert?.parameters[0]).toBe("company-a");
  }, 20000);
});
