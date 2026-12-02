// BURI DESIGN ka misaal. Ye server mein register nahi hota.
// Sirf comparison ke liye rakha hai, notes tools ke saath.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadTool(server: McpServer) {
  server.registerTool(
    "do_it",
    {
      description: "does stuff",
      inputSchema: {
        a: z.string(),
        b: z.any().optional(),
        c: z.string().optional(),
      },
    },
    async ({ a, b, c }) => ({
      content: [{ type: "text", text: JSON.stringify({ a, b, c }) }],
    }),
  );
}