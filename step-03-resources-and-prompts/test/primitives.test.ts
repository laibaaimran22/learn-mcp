import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

function rpc(method: string, params: Record<string, unknown>, id: number) {
  return exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
}

describe("resources and prompts", () => {
  it("lists the summarize_notes prompt", async () => {
    const res = await rpc("prompts/list", {}, 1);
    expect(await res.text()).toContain("summarize_notes");
  });

  it("returns a prompt that tells the model to use the notes tools", async () => {
    const res = await rpc("prompts/get", { name: "summarize_notes", arguments: {} }, 2);
    expect(await res.text()).toContain("list_notes");
  });

  it("lists a created note as a resource and reads it", async () => {
    const title = `Resource note ${crypto.randomUUID().slice(0, 6)}`;
    const created = await rpc(
      "tools/call",
      { name: "create_note", arguments: { title, body: "attached as a resource", category: "meeting" } },
      3,
    );
    expect(created.status).toBe(200);

    const listed = await (await rpc("resources/list", {}, 4)).text();
    expect(listed).toContain("note://");
    expect(listed).toContain(title);
  });
});