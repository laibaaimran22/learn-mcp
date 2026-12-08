import { vi } from "vitest";
import { isCallToolResult, isInputRequiredResult, McpServer, type ServerContext } from "@modelcontextprotocol/server";
import {
  registerBusinessTools,
  type CompanyDirectory,
  type OrganizationMemberships,
  type SettingsCache,
} from "../src/business-tools";
import type { DatabaseClient, DatabaseRow } from "../src/database";
import type { TenantDatabase, TenantTier } from "../src/tenant";

/**
 * Records every statement a tool runs and replays queued result rows, so a test
 * can assert which company was passed and what the tool did with the answer.
 */
export class RecordingDatabase implements TenantDatabase {
  readonly calls: Array<{ statement: string; parameters: readonly unknown[] }> = [];

  constructor(private readonly responses: DatabaseRow[][] = []) {}

  async transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client: DatabaseClient = {
      query: async (statement, parameters) => {
        this.calls.push({ statement, parameters });
        if (statement.includes("set_config")) return [];
        return this.responses.shift() ?? [];
      },
    };
    return work(client);
  }

  /** Statements the tool itself ran, without the tenant handshake. */
  get queries(): Array<{ statement: string; parameters: readonly unknown[] }> {
    return this.calls.filter((call) => !call.statement.includes("set_config"));
  }
}

export interface MemorySettings extends SettingsCache {
  readonly values: Map<string, string>;
}

export function memorySettings(initial: Record<string, string> = {}): MemorySettings {
  const values = new Map(Object.entries(initial));

  return {
    values,
    async get(key) {
      return values.get(key) ?? null;
    },
    async put(key, value) {
      values.set(key, value);
    },
    async remove(key) {
      values.delete(key);
    },
  };
}

export interface RecordedCalls {
  invites: Array<{ email: string; organizationId: string; inviterId: string }>;
  removals: Array<{ email: string; organizationId: string; callerId: string }>;
}

export function recordingCalls(): RecordedCalls {
  return { invites: [], removals: [] };
}

export function recordingMemberships(calls: RecordedCalls): OrganizationMemberships {
  return {
    async invite(input) {
      calls.invites.push(input);
      return { invitationId: "inv-1" };
    },
    async remove(input) {
      calls.removals.push(input);
      return { removedUserId: "user-9" };
    },
  };
}

export interface ToolCallOptions {
  organizationId?: string;
  userId?: string;
  role?: "admin" | "member" | "guest";
  tier?: TenantTier;
  database?: RecordingDatabase;
  settings?: MemorySettings;
  directory?: CompanyDirectory;
  memberships?: OrganizationMemberships;
  /** Filled with the tier of every database factory call the tool made. */
  tiersUsed?: TenantTier[];
}

export interface ToolCallResult {
  isError: boolean;
  payload: Record<string, unknown>;
  database: RecordingDatabase;
  settings: MemorySettings;
  tiersUsed: TenantTier[];
}

export const SETTINGS_KEY_COMPANY_A = "org:company-a:settings";

/**
 * Registers the business tools with a verified-looking authorization context and
 * calls one tool exactly as the MCP server would.
 */
export async function callCompanyTool(
  name: string,
  args: Record<string, unknown>,
  options: ToolCallOptions = {},
): Promise<ToolCallResult> {
  const database = options.database ?? new RecordingDatabase();
  const settings = options.settings ?? memorySettings();
  const tiersUsed = options.tiersUsed ?? [];
  const directory: CompanyDirectory = options.directory ?? { listForUser: async () => [] };
  const memberships = options.memberships ?? recordingMemberships(recordingCalls());

  const server = new McpServer({ name: "company-tool-test", version: "1.0.0" });
  const registerTool = vi.spyOn(server, "registerTool");

  registerBusinessTools(
    server,
    () => ({
      organizationId: options.organizationId ?? "company-a",
      userId: options.userId ?? "user-1",
      role: options.role ?? "member",
      tier: options.tier ?? "shared",
    }),
    (tier = "shared") => {
      tiersUsed.push(tier);
      return database;
    },
    { settings, directory, memberships },
  );

  const registration = registerTool.mock.calls.find(([toolName]) => toolName === name);
  if (!registration) throw new Error(`Tool ${name} was not registered.`);

  const testContext = {
    http: {
      authInfo: {
        extra: {
          authorizationContext: {
            organizationId: options.organizationId ?? "company-a",
            userId: options.userId ?? "user-1",
            role: options.role ?? "member",
            tier: options.tier ?? "shared",
          },
        },
      },
    },
  } as unknown as ServerContext;
  const result = await registration[2](args as never, testContext);
  if (isInputRequiredResult(result)) {
    return {
      isError: false,
      payload: { inputRequired: true, requestState: result.requestState } as Record<string, unknown>,
      database,
      settings,
      tiersUsed,
    };
  }
  if (!isCallToolResult(result)) throw new Error(`Tool ${name} did not return an MCP tool result.`);

  const text = result.content.find((block) => block.type === "text");
  if (text?.type !== "text") throw new Error(`Tool ${name} returned no text content.`);

  return {
    isError: result.isError === true,
    payload: JSON.parse(text.text) as Record<string, unknown>,
    database,
    settings,
    tiersUsed,
  };
}
