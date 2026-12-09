import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTestUser } from "./helpers";
import {
  getConfirmationCodec,
  mintConfirmation,
  verifyConfirmation,
  hashArguments,
} from "../src/confirmation";

function fakeContext(user: { id: string; organizationId: string }) {
  return {
    http: {
      authInfo: {
        extra: {
          authorizationContext: {
            userId: user.id,
            organizationId: user.organizationId,
            role: "admin",
          },
        },
      },
    },
  };
}

describe("Step 16 confirmation sealing", () => {
  it("mints and verifies a confirmation for the same user/company/args", async () => {
    const user = await createTestUser();
    const ctx = fakeContext(user);
    const args = { email: "someone@example.test" };
    const token = await mintConfirmation(ctx, "remove_member", args);
    expect(typeof token).toBe("string");
    const payload = await verifyConfirmation(ctx, token, "remove_member", args);
    expect(payload.orgId).toBe(user.organizationId);
    expect(payload.userId).toBe(user.id);
  });

  it("rejects a replayed confirmation", async () => {
    const user = await createTestUser();
    const ctx = fakeContext(user);
    const args = { email: "replay@example.test" };
    const token = await mintConfirmation(ctx, "remove_member", args);
    await verifyConfirmation(ctx, token, "remove_member", args);
    await expect(verifyConfirmation(ctx, token, "remove_member", args)).rejects.toThrow();
  });

  it("rejects a token when the arguments change", async () => {
    const user = await createTestUser();
    const ctx = fakeContext(user);
    const token = await mintConfirmation(ctx, "remove_member", { email: "a@example.test" });
    await expect(
      verifyConfirmation(ctx, token, "remove_member", { email: "b@example.test" }),
    ).rejects.toThrow();
  });

  it("rejects a token minted for another user (bind mismatch)", async () => {
    const userA = await createTestUser();
    const userB = await createTestUser();
    const ctxA = fakeContext(userA);
    const ctxB = fakeContext(userB);
    const args = { email: "x@example.test" };
    const token = await mintConfirmation(ctxA, "remove_member", args);
    await expect(verifyConfirmation(ctxB, token, "remove_member", args)).rejects.toThrow();
  });

  it("produces a stable argument hash", async () => {
    const h1 = await hashArguments({ a: 1, b: "two" });
    const h2 = await hashArguments({ a: 1, b: "two" });
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });
});
