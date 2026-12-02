import { describe, expect, it } from "vitest";
import { createTestUser, toolCall } from "./helpers";

describe("notes tools", () => {
  it("creates a note and lists it", async () => {
    const user = await createTestUser();
    const title = `Call Ali ${crypto.randomUUID().slice(0, 6)}`;
    const created = await toolCall(
      user.token,
      "create_note",
      { title, body: "Wants a price list on Friday", category: "call" },
      1,
    );
    expect(created.status).toBe(200);
    expect(await created.text()).toContain(title);

    const listed = await toolCall(user.token, "list_notes", {}, 2);
    expect(await listed.text()).toContain(title);
  });

  it("returns a recoverable error for an unknown id", async () => {
    const user = await createTestUser();
    const res = await toolCall(user.token, "get_note", { id: "does-not-exist" }, 3);
    expect(await res.text()).toContain("list_notes");
  });

  it("keeps 20 concurrent creates separate", async () => {
    const user = await createTestUser();
    const titles = Array.from({ length: 20 }, (_, i) => `Concurrent ${i} ${crypto.randomUUID().slice(0, 6)}`);
    const responses = await Promise.all(
      titles.map((t, i) => toolCall(user.token, "create_note", { title: t, body: "test" }, i + 10)),
    );
    const bodies = await Promise.all(responses.map((r) => r.text()));
    bodies.forEach((body, i) => expect(body).toContain(titles[i]));
  });
});
