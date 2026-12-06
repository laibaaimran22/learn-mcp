import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  forTenant,
  normalizeTenantTier,
  resolveTenant,
  resolveTenantFromAuthorization,
  TenantContextMissingError,
  tenantKey,
  tenantKeyForOrganization,
  tenantObjectName,
} from "../src/tenant";
import { hyperdriveBindingName, resolveConnectionString } from "../src/database";
import { RecordingDatabase } from "./company-harness";

/** The MCP auth info shape `requireMcpAuth` attaches to every tool call. */
function verifiedContext(overrides: Record<string, unknown> = {}) {
  return {
    http: {
      authInfo: {
        extra: {
          authorizationContext: {
            organizationId: "company-a",
            userId: "user-1",
            role: "admin",
            tier: "shared",
            ...overrides,
          },
        },
      },
    },
  };
}

describe("Step 07 tenant context", () => {
  it("only accepts the two known tiers and defaults anything else to shared", () => {
    expect(normalizeTenantTier("enterprise")).toBe("enterprise");
    expect(normalizeTenantTier("shared")).toBe("shared");
    expect(normalizeTenantTier("gold")).toBe("shared");
    expect(normalizeTenantTier(undefined)).toBe("shared");
  });

  it("builds the tenant from the server-resolved authorization", () => {
    expect(
      resolveTenantFromAuthorization({
        organizationId: "company-a",
        userId: "user-1",
        role: "admin",
        tier: "enterprise",
      }),
    ).toEqual({ orgId: "company-a", userId: "user-1", role: "admin", tier: "enterprise" });
  });

  it("defaults role and tier instead of trusting missing values", () => {
    expect(
      resolveTenantFromAuthorization({ organizationId: "company-a", userId: "user-1" }),
    ).toEqual({
      orgId: "company-a",
      userId: "user-1",
      role: "member",
      tier: "shared",
    });
  });

  it("rejects a missing user id", () => {
    expect(() => resolveTenantFromAuthorization({ organizationId: "company-a" })).toThrow(
      TenantContextMissingError,
    );
  });

  it("refuses to resolve a tenant without a company", () => {
    expect(() => resolveTenantFromAuthorization({ organizationId: "" })).toThrow(
      TenantContextMissingError,
    );
    expect(() => resolveTenantFromAuthorization({})).toThrow(TenantContextMissingError);
  });

  it("reads the tenant from the MCP auth info, not from the request body", () => {
    expect(resolveTenant(verifiedContext())).toEqual({
      orgId: "company-a",
      userId: "user-1",
      role: "admin",
      tier: "shared",
    });
    expect(resolveTenant(verifiedContext({ tier: "enterprise" })).tier).toBe("enterprise");
  });

  it("rejects a request with no authenticated context", () => {
    expect(() => resolveTenant({})).toThrow(/Authenticated request context is unavailable/);
    expect(() => resolveTenant({ authInfo: { extra: {} } })).toThrow(
      /Verified organization membership context is unavailable/,
    );
  });
});

describe("Step 07 tenant-scoped keys", () => {
  it("prefixes every key with the verified company", () => {
    expect(tenantKeyForOrganization("company-a", "settings")).toBe("org:company-a:settings");
    expect(tenantKeyForOrganization("company-b", "user", "user-1")).toBe(
      "org:company-b:user:user-1",
    );
    expect(tenantKey(verifiedContext(), "settings")).toBe("org:company-a:settings");
    expect(tenantObjectName(verifiedContext())).toBe("org:company-a:user:user-1");
  });

  it("never produces a key without a company", () => {
    expect(() => tenantKeyForOrganization("")).toThrow(TenantContextMissingError);
    expect(() => tenantKey({}, "settings")).toThrow(/Authenticated request context/);
  });

  it("gives two companies different keys for the same setting", () => {
    const companyA = tenantKeyForOrganization("company-a", "settings");
    const companyB = tenantKeyForOrganization("company-b", "settings");
    expect(companyA).not.toBe(companyB);
  });
});

describe("Step 07 database routing", () => {
  it("maps each tier to its own Hyperdrive binding", () => {
    expect(hyperdriveBindingName("shared")).toBe("HYPERDRIVE");
    expect(hyperdriveBindingName("enterprise")).toBe("HYPERDRIVE_ENTERPRISE");
  });

  it("reads a different connection string for each tier", () => {
    const shared = resolveConnectionString("shared");
    const enterprise = resolveConnectionString("enterprise");

    // Each tier must read its own binding: locally that is the placeholder from
    // vitest.config.mts (or the real value in .dev.vars when present), and in
    // production it is the Hyperdrive string. Comparing against the bindings
    // keeps this true in both cases, instead of asserting a placeholder shape
    // that disappears as soon as a real connection string is configured.
    expect(shared).toBe(env.HYPERDRIVE.connectionString);
    expect(enterprise).toBe(env.HYPERDRIVE_ENTERPRISE.connectionString);
    expect(shared.length).toBeGreaterThan(0);
    expect(enterprise.length).toBeGreaterThan(0);
    expect(shared).not.toBe(enterprise);
  });

  it("defaults to the shared binding when no tier is given", () => {
    expect(resolveConnectionString()).toBe(resolveConnectionString("shared"));
  });
});

describe("Step 07 tenant transaction", () => {
  it("sets the tenant as a parameter before the work runs", async () => {
    const database = new RecordingDatabase();
    await forTenant(database, "company-a", async (client) => {
      await client.query("SELECT 1", []);
    });

    expect(database.calls[0]).toEqual({
      statement: "SELECT set_config('app.tenant_id', $1, true)",
      parameters: ["company-a"],
    });
    expect(database.calls[1].statement).toBe("SELECT 1");
  });

  it("never opens a transaction without a company", async () => {
    const database = new RecordingDatabase();
    await expect(forTenant(database, "", async () => "never")).rejects.toBeInstanceOf(
      TenantContextMissingError,
    );
    expect(database.calls).toHaveLength(0);
  });
});
