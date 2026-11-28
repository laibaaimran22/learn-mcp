import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

function callGreet(name: string, id: number) {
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
      params: { name: "greet", arguments: { name } },
    }),
  });
}

describe("stateless MCP server", () => {
  it("answers one greet call", async () => {
    const res = await callGreet("Laiba", 1);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Hello, Laiba!");
  });

  it("keeps 20 concurrent responses separate", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person${i}`);
    const responses = await Promise.all(names.map((n, i) => callGreet(n, i + 1)));
    const bodies = await Promise.all(responses.map((r) => r.text()));

    bodies.forEach((body, i) => {
      expect(body).toContain(`Hello, ${names[i]}!`);
    });
  });
});