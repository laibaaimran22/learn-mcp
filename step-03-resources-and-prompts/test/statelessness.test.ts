import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

function call(name: string, args: Record<string, unknown>, id: number) {
  return exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
}

describe("notes tools", () => {
  it("creates a note and lists it", async () => {
    const title = `Call Ali ${crypto.randomUUID().slice(0, 6)}`;
    const created = await call("create_note", { title, body: "Wants a price list on Friday", category: "call" }, 1);
    expect(created.status).toBe(200);
    expect(await created.text()).toContain(title);

    const listed = await call("list_notes", {}, 2);
    expect(await listed.text()).toContain(title);
  });

  it("returns a recoverable error for an unknown id", async () => {
    const res = await call("get_note", { id: "does-not-exist" }, 3);
    expect(await res.text()).toContain("list_notes");
  });

  it("keeps 20 concurrent creates separate", async () => {
    const titles = Array.from({ length: 20 }, (_, i) => `Concurrent ${i} ${crypto.randomUUID().slice(0, 6)}`);
    const responses = await Promise.all(
      titles.map((t, i) => call("create_note", { title: t, body: "test" }, i + 10)),
    );
    const bodies = await Promise.all(responses.map((r) => r.text()));
    bodies.forEach((body, i) => expect(body).toContain(titles[i]));
  });
});