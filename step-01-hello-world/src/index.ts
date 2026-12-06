import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Har request par naya server banta hai. Koi state memory mein nahi rehti.
function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      description: "Greets a person by name with a friendly message.",
      inputSchema: { name: z.string().min(1).describe("The person's name") },
    },
    async ({ name }) => ({
      content: [{ type: "text", text: `Hello, ${name}! Welcome to Stockroom.` }],
    }),
  );

  server.registerTool(
    "get_time",
    {
      description:
        "Returns the current date and time. Optionally takes an IANA timezone such as Asia/Karachi. Defaults to UTC.",
      inputSchema: {
        timezone: z.string().optional().describe("IANA timezone, e.g. Asia/Karachi"),
      },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      try {
        const text = new Intl.DateTimeFormat("en-GB", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: tz,
        }).format(new Date());
        return { content: [{ type: "text", text: `${text} (${tz})` }] };
      } catch {
        return {
          isError: true,
          content: [
            { type: "text", text: `Unknown timezone "${tz}". Use an IANA name like Asia/Karachi.` },
          ],
        };
      }
    },
  );

  return server;
}

// Handler sirf ek baar, module level par banta hai.
const handler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;