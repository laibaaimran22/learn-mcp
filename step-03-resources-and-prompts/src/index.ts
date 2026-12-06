import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

const CATEGORIES = ["call", "meeting", "follow-up", "general"] as const;
const PREFIX = "note:";

const noteShape = {
  id: z.string(),
  title: z.string(),
  body: z.string(),
  category: z.enum(CATEGORIES),
  createdAt: z.string(),
};

type Note = z.infer<z.ZodObject<typeof noteShape>>;
type NoteMeta = { title: string; category: (typeof CATEGORIES)[number] };

function notFound(id: string) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `No note with id "${id}". Call list_notes to see the valid ids, then try again.`,
      },
    ],
  };
}

// Har request par naya server banta hai. Notes KV mein rehte hain, memory mein nahi.
function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });

  // ---------- TOOLS (model chunta hai) ----------
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "Lists saved account notes (id, title, category). Use this first when the user asks what notes exist, or when you need a note's id. It does not return note bodies: call get_note for that.",
      inputSchema: {
        category: z.enum(CATEGORIES).optional().describe("Only list notes in this category"),
      },
      outputSchema: {
        notes: z.array(z.object({ id: z.string(), title: z.string(), category: z.enum(CATEGORIES) })),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ category }) => {
      const listed = await env.NOTES.list<NoteMeta>({ prefix: PREFIX });
      const notes = listed.keys
        .map((k) => ({
          id: k.name.slice(PREFIX.length),
          title: k.metadata?.title ?? "(untitled)",
          category: k.metadata?.category ?? ("general" as const),
        }))
        .filter((n) => !category || n.category === category);
      const text = notes.length
        ? notes.map((n) => `${n.id}: ${n.title} [${n.category}]`).join("\n")
        : "No notes found.";
      return { content: [{ type: "text", text }], structuredContent: { notes } };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get note",
      description:
        "Returns one full note (title, body, category, created time) by its id. Use list_notes first if you do not know the id.",
      inputSchema: { id: z.string().min(1).max(64).describe("The note id from list_notes") },
      outputSchema: { note: z.object(noteShape) },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const note = await env.NOTES.get<Note>(PREFIX + id, "json");
      if (!note) return notFound(id);
      return {
        content: [{ type: "text", text: `${note.title} [${note.category}]\n${note.body}` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create note",
      description:
        "Saves a new account note, for example a call with a customer or a follow-up to do. Use it when the user asks to remember, save or write down something. Returns the new note with its id.",
      inputSchema: {
        title: z.string().min(1).max(100).describe("Short title, e.g. 'Call with Ali, Karachi Foods'"),
        body: z.string().min(1).max(2000).describe("The note text"),
        category: z.enum(CATEGORIES).default("general").describe("Kind of note"),
      },
      outputSchema: { note: z.object(noteShape) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ title, body, category }) => {
      const note = {
        id: crypto.randomUUID().slice(0, 8),
        title,
        body,
        category,
        createdAt: new Date().toISOString(),
      };
      await env.NOTES.put(PREFIX + note.id, JSON.stringify(note), { metadata: { title, category } });
      handler.notify.resourcesChanged();
      return {
        content: [{ type: "text", text: `Saved note ${note.id}: ${title}` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete note",
      description:
        "Permanently deletes one note by its id. Only use it when the user clearly asks to delete a note. Use list_notes first if you do not know the id.",
      inputSchema: { id: z.string().min(1).max(64).describe("The note id from list_notes") },
      outputSchema: { id: z.string(), deleted: z.boolean() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const existing = await env.NOTES.get(PREFIX + id);
      if (existing === null) return notFound(id);
      await env.NOTES.delete(PREFIX + id);
      handler.notify.resourcesChanged();
      return {
        content: [{ type: "text", text: `Deleted note ${id}` }],
        structuredContent: { id, deleted: true },
      };
    },
  );

  // ---------- RESOURCE (app ya user chunta hai) ----------
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const listed = await env.NOTES.list<NoteMeta>({ prefix: PREFIX });
        return {
          resources: listed.keys.map((k) => ({
            uri: `note://${k.name.slice(PREFIX.length)}`,
            name: k.metadata?.title ?? "(untitled)",
            mimeType: "text/plain",
          })),
        };
      },
    }),
    {
      title: "Account note",
      description: "One saved account note. The text holds the note's title, category and body.",
      mimeType: "text/plain",
    },
    async (uri, { id }) => {
      const noteId = Array.isArray(id) ? id[0] : id;
      const note = await env.NOTES.get<Note>(PREFIX + noteId, "json");
      if (!note) {
        throw new Error(`No note with id "${noteId}". Read the resource list to see the valid notes.`);
      }
      return {
        contents: [
          { uri: uri.href, mimeType: "text/plain", text: `${note.title} [${note.category}]\n${note.body}` },
        ],
      };
    },
  );

  // ---------- PROMPT (user chunta hai) ----------
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Ask for a short summary of the saved account notes, optionally for one category.",
      argsSchema: z.object({
        category: z.enum(CATEGORIES).optional().describe("Only summarize notes in this category"),
      }),
    },
    ({ category }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: category
              ? `Use the list_notes tool with category "${category}", read each note with get_note, then write a short summary of them: who each note is about, what was asked, and what is still to do.`
              : `Use the list_notes tool, read each note with get_note, then write a short summary of all my notes: who each note is about, what was asked, and what is still to do.`,
          },
        },
      ],
    }),
  );

  return server;
}

// Handler sirf ek baar, file ke upar banta hai, taake notify uske streams tak pahunche.
const handler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;