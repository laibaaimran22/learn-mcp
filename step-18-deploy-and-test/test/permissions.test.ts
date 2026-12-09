import { describe, expect, it } from "vitest";
import {
  callCompanyTool,
  memorySettings,
  RecordingDatabase,
  recordingCalls,
  recordingMemberships,
  SETTINGS_KEY_COMPANY_A,
} from "./company-harness";

const COMPANY_B_SETTINGS_KEY = "org:company-b:settings";

describe("Step 07 company settings permissions", () => {
  it("denies a member before any database work happens", async () => {
    const { payload, database, settings } = await callCompanyTool(
      "update_company_settings",
      { currency: "GBP" },
      { role: "member" },
    );

    expect(payload).toEqual({
      error: "FORBIDDEN",
      message: "Only company admins can update settings.",
    });
    expect(database.calls).toHaveLength(0);
    expect(settings.values.has(SETTINGS_KEY_COMPANY_A)).toBe(false);
  });

  it("denies a guest", async () => {
    const { payload, database } = await callCompanyTool(
      "update_company_settings",
      { currency: "GBP" },
      { role: "guest" },
    );

    expect(payload.error).toBe("FORBIDDEN");
    expect(database.calls).toHaveLength(0);
  });

  it("lets an admin update and refreshes only this company's cache entry", async () => {
    const database = new RecordingDatabase([
      // the row stored in Neon today
      [{ currency: "USD", fiscal_year_start: 1, sales_threshold: 0 }],
      // the row the upsert returns
      [{ currency: "EUR", fiscal_year_start: 1, sales_threshold: 0 }],
    ]);
    const settings = memorySettings({
      [SETTINGS_KEY_COMPANY_A]: JSON.stringify({ currency: "USD", fiscalYearStart: 1, salesThreshold: 0 }),
      [COMPANY_B_SETTINGS_KEY]: JSON.stringify({ currency: "JPY", fiscalYearStart: 4, salesThreshold: 9 }),
    });

    const { payload, database: used } = await callCompanyTool(
      "update_company_settings",
      { currency: "EUR" },
      { role: "admin", database, settings },
    );

    expect(payload).toEqual({ currency: "EUR", fiscalYearStart: 1, salesThreshold: 0 });
    expect(JSON.parse(settings.values.get(SETTINGS_KEY_COMPANY_A) ?? "null")).toEqual({
      currency: "EUR",
      fiscalYearStart: 1,
      salesThreshold: 0,
      playbook: "",
    });
    // The other company's cached copy must be byte-for-byte untouched.
    expect(settings.values.get(COMPANY_B_SETTINGS_KEY)).toBe(
      JSON.stringify({ currency: "JPY", fiscalYearStart: 4, salesThreshold: 9 }),
    );

    const upsert = used.queries.at(-1);
    expect(upsert?.statement).toContain("INSERT INTO public.company_settings");
    expect(upsert?.parameters[0]).toBe("company-a");
  });

  it("keeps the stored values that a partial update does not mention", async () => {
    const database = new RecordingDatabase([
      [{ currency: "GBP", fiscal_year_start: 4, sales_threshold: 250 }],
      [{ currency: "GBP", fiscal_year_start: 4, sales_threshold: 900 }],
    ]);

    const { payload } = await callCompanyTool(
      "update_company_settings",
      { salesThreshold: 900 },
      { role: "admin", database },
    );

    expect(payload).toEqual({ currency: "GBP", fiscalYearStart: 4, salesThreshold: 900 });
    expect(database.queries.at(-1)?.parameters).toEqual(["company-a", "GBP", 4, 900]);
  });

  it("lets a member read the cache without touching Neon", async () => {
    const settings = memorySettings({
      [SETTINGS_KEY_COMPANY_A]: JSON.stringify({
        currency: "CAD",
        fiscalYearStart: 7,
        salesThreshold: 12,
      }),
    });

    const { payload, database } = await callCompanyTool("get_company_settings", {}, { settings });

    expect(payload).toEqual({ currency: "CAD", fiscalYearStart: 7, salesThreshold: 12 });
    expect(database.calls).toHaveLength(0);
  });

  it("fills the cache from Neon on a miss", async () => {
    const database = new RecordingDatabase([
      [{ currency: "AUD", fiscal_year_start: 7, sales_threshold: 5 }],
    ]);

    const { payload, settings } = await callCompanyTool(
      "get_company_settings",
      {},
      { database, settings: memorySettings() },
    );
    expect(payload).toEqual({ currency: "AUD", fiscalYearStart: 7, salesThreshold: 5 });
    expect(JSON.parse(settings.values.get(SETTINGS_KEY_COMPANY_A) ?? "null")).toEqual({
      currency: "AUD",
      fiscalYearStart: 7,
      salesThreshold: 5,
      playbook: "",
    });
    expect(database.queries[0].parameters).toEqual(["company-a"]);
  });
});

describe("Step 07 membership permissions", () => {
  it("lists only the signed-in user's companies", async () => {
    const seen: string[] = [];
    const directory = {
      async listForUser(userId: string) {
        seen.push(userId);
        return [{ id: "company-a", name: "Acme", role: "admin" }];
      },
    };

    const { payload } = await callCompanyTool("list_my_companies", {}, { userId: "user-7", directory });

    expect(seen).toEqual(["user-7"]);
    expect(payload.companies).toEqual([{ id: "company-a", name: "Acme", role: "admin" }]);
  });

  it("lets an admin invite into the company the token already speaks for", async () => {
    const calls = recordingCalls();

    const { payload } = await callCompanyTool(
      "invite_member",
      { email: "New.Member@Example.com" },
      { role: "admin", organizationId: "company-a", memberships: recordingMemberships(calls) },
    );

    expect(payload.invitationId).toBe("inv-1");
    expect(calls.invites).toHaveLength(1);
    expect(calls.invites[0].email).toBe("new.member@example.com");
    expect(calls.invites[0].organizationId).toBe("company-a");
    // The inviter is the caller the token was verified for, never a tool argument.
    expect(calls.invites[0].inviterId).toBe("user-1");
  });

  it("denies a member inviting anyone", async () => {
    const calls = recordingCalls();

    const { payload } = await callCompanyTool(
      "invite_member",
      { email: "new.member@example.com" },
      { role: "member", memberships: recordingMemberships(calls) },
    );

    expect(payload.error).toBe("FORBIDDEN");
    expect(calls.invites).toHaveLength(0);
  });

  it("lets an admin remove a member by email inside the verified company", async () => {
    const calls = recordingCalls();
    const memberships = recordingMemberships(calls);
    const options = { role: "admin" as const, organizationId: "company-a", userId: "user-1", memberships };

    const first = await callCompanyTool("remove_member", { email: "User.Nine@Example.com" }, options);
    expect(first.payload.requestState).toBeTruthy();
    const confirmationToken = first.payload.requestState as string;

    const { payload } = await callCompanyTool(
      "remove_member",
      { email: "User.Nine@Example.com", confirmationToken },
      options,
    );

    expect(payload.removed).toBe(true);
    expect(payload.email).toBe("user.nine@example.com");
    // The company and the caller both come from the verified request, never
    // from the tool arguments: there is no way to name another company here.
    expect(calls.removals).toEqual([
      { email: "user.nine@example.com", organizationId: "company-a", callerId: "user-1" },
    ]);
  });

  it("denies a member removing anyone", async () => {
    const calls = recordingCalls();

    const { payload } = await callCompanyTool(
      "remove_member",
      { email: "user.nine@example.com" },
      { role: "member", memberships: recordingMemberships(calls) },
    );

    expect(payload.error).toBe("FORBIDDEN");
    expect(calls.removals).toHaveLength(0);
  });

});
