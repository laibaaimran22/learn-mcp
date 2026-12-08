import { describe, expect, it } from "vitest";
import { z } from "zod";

describe("Step 16 input validation", () => {
  it("rejects oversized strings via zod max", () => {
    const schema = z.object({ name: z.string().max(10) });
    expect(() => schema.parse({ name: "a".repeat(11) })).toThrow();
    expect(schema.parse({ name: "short" }).name).toBe("short");
  });

  it("rejects invalid email", () => {
    const schema = z.object({ email: z.string().email() });
    expect(() => schema.parse({ email: "not-an-email" })).toThrow();
  });

  it("rejects out-of-range numbers", () => {
    const schema = z.object({ limit: z.number().int().min(1).max(100) });
    expect(() => schema.parse({ limit: 10_000 })).toThrow();
    expect(() => schema.parse({ limit: 0 })).toThrow();
  });
});
