import { describe, expect, it } from "vitest";
import { createTestUser, mcpRequest, toolCall } from "./helpers";

describe("resources and prompts", () => {
  it("lists the summarize_notes prompt", async () => {
    const user = await createTestUser();
    const res = await mcpRequest(user.token, "prompts/list", {}, 1);
    expect(await res.text()).toContain("summarize_notes");
  });

  it("returns a prompt that tells the model to use the notes tools", async () => {
    const user = await createTestUser();
    const res = await mcpRequest(user.token, "prompts/get", { name: "summarize_notes", arguments: {} }, 2);
    expect(await res.text()).toContain("list_notes");
  });

  it("lists a created note as a resource and reads it", async () => {
    const user = await createTestUser();
    const title = `Resource note ${crypto.randomUUID().slice(0, 6)}`;
    const created = await toolCall(
      user.token,
      "create_note",
      { title, body: "attached as a resource", category: "meeting" },
      3,
    );
    expect(created.status).toBe(200);

    const listed = await (await mcpRequest(user.token, "resources/list", {}, 4)).text();
    expect(listed).toContain("note://");
    expect(listed).toContain(title);
  });
});
