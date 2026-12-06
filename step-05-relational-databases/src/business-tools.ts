import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  BUSINESS_QUESTIONS,
  answerBusinessQuestion,
  compareDesigns,
} from "./business-queries";
import { createDatabase } from "./database";

const TABLES = [
  ["staging", "flat_sales"],
  ["staging", "flat_sales_1nf"],
  ["normalization_2nf", "orders_2nf"],
  ["normalization_2nf", "products_2nf"],
  ["normalization_2nf", "order_items_2nf"],
  ["public", "customers"],
  ["public", "categories"],
  ["public", "products"],
  ["public", "orders"],
  ["public", "order_items"],
] as const;

const COLUMNS_QUERY = `
SELECT table_schema, table_name, column_name, data_type, is_nullable, ordinal_position
FROM information_schema.columns
WHERE (table_schema, table_name) IN (
  ('staging', 'flat_sales'),
  ('staging', 'flat_sales_1nf'),
  ('normalization_2nf', 'orders_2nf'),
  ('normalization_2nf', 'products_2nf'),
  ('normalization_2nf', 'order_items_2nf'),
  ('public', 'customers'),
  ('public', 'categories'),
  ('public', 'products'),
  ('public', 'orders'),
  ('public', 'order_items')
)
ORDER BY table_schema, table_name, ordinal_position`;

const KEYS_QUERY = `
SELECT tc.table_schema, tc.table_name, tc.constraint_name, tc.constraint_type,
       ARRAY(
         SELECT key_column.column_name
         FROM information_schema.key_column_usage AS key_column
         WHERE key_column.table_schema = tc.table_schema
           AND key_column.table_name = tc.table_name
           AND key_column.constraint_schema = tc.constraint_schema
           AND key_column.constraint_name = tc.constraint_name
         ORDER BY key_column.ordinal_position
       ) AS columns,
       max(reference.table_schema) AS referenced_schema,
       max(reference.table_name) AS referenced_table
FROM information_schema.table_constraints AS tc
LEFT JOIN information_schema.constraint_column_usage AS reference
  ON reference.constraint_schema = tc.constraint_schema
 AND reference.constraint_name = tc.constraint_name
WHERE tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
  AND (tc.table_schema, tc.table_name) IN (
    ('staging', 'flat_sales'),
    ('staging', 'flat_sales_1nf'),
    ('normalization_2nf', 'orders_2nf'),
    ('normalization_2nf', 'products_2nf'),
    ('normalization_2nf', 'order_items_2nf'),
    ('public', 'customers'),
    ('public', 'categories'),
    ('public', 'products'),
    ('public', 'orders'),
    ('public', 'order_items')
  )
GROUP BY tc.table_schema, tc.table_name, tc.constraint_schema,
         tc.constraint_name, tc.constraint_type
ORDER BY tc.table_schema, tc.table_name, tc.constraint_type, tc.constraint_name`;

const rowSchema = z.record(z.string(), z.unknown());
const rowsSchema = z.array(rowSchema);
const questionSchema = z.enum(BUSINESS_QUESTIONS);

export interface BusinessAuthorization {
  organizationId: string;
}

type AuthorizationResolver = (context: unknown) => BusinessAuthorization;

function requireOrganization(
  context: unknown,
  getAuthorizationContext: AuthorizationResolver,
): string {
  const organizationId = getAuthorizationContext(context).organizationId;
  if (!organizationId) {
    throw new Error("The authenticated company context is missing.");
  }
  return organizationId;
}

function toolResult(payload: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

export function registerBusinessTools(
  server: McpServer,
  getAuthorizationContext: AuthorizationResolver,
  createDatabaseClient: () => ReturnType<typeof createDatabase> = createDatabase,
): void {
  server.registerTool(
    "describe_schema",
    {
      description:
        "Describe the fixed Step 05 sales tables, columns, and primary, foreign-key, and unique constraints. Does not return sales rows.",
      inputSchema: {},
      outputSchema: {
        tables: rowsSchema,
        columns: rowsSchema,
        keys: rowsSchema,
      },
      annotations: { readOnlyHint: true },
    },
    async (_args, context) => {
      requireOrganization(context, getAuthorizationContext);
      const database = createDatabaseClient();
      const [columns, keys] = await Promise.all([
        database.query(COLUMNS_QUERY, []),
        database.query(KEYS_QUERY, []),
      ]);
      return toolResult({
        tables: TABLES.map(([schema, name]) => ({ schema, name })),
        columns,
        keys,
      });
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      description:
        "Answer one of the ten fixed sales questions for the authenticated company. The server selects a parameterized query; arbitrary SQL is not accepted.",
      inputSchema: {
        question: questionSchema.describe("Choose a supported business question."),
      },
      outputSchema: { rows: rowsSchema },
      annotations: { readOnlyHint: true },
    },
    async ({ question }, context) => {
      const organizationId = requireOrganization(context, getAuthorizationContext);
      const rows = await answerBusinessQuestion(
        createDatabaseClient(),
        question,
        organizationId,
      );
      return toolResult({ rows });
    },
  );

  server.registerTool(
    "compare_designs",
    {
      description:
        "Run the same fixed business question over the tenant's messy staging.flat_sales export and 3NF tables, then compare results and explain design trade-offs.",
      inputSchema: {
        question: questionSchema.describe("Choose a supported business question."),
      },
      outputSchema: {
        flat: rowsSchema,
        normalized: rowsSchema,
        resultsMatch: z.boolean(),
        designNotes: z.array(z.string()),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ question }, context) => {
      const organizationId = requireOrganization(context, getAuthorizationContext);
      const comparison = await compareDesigns(
        createDatabaseClient(),
        question,
        organizationId,
      );
      return toolResult(comparison);
    },
  );
}
