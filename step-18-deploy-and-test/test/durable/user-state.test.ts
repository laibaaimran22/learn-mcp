import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  DRAFT_TTL_MS,
  WRITE_LIMIT,
  type UserStateStub,
} from "../../src/user-state";

function rawStub(name: string) {
  return env.USER_STATE.get(env.USER_STATE.idFromName(name));
}

function stubFor(name: string): UserStateStub {
  return rawStub(name) as unknown as UserStateStub;
}

describe("UserState object", () => {
  it("keeps each user's draft separate", async () => {
    const alice = stubFor("org:company-a:user:alice");
    const bob = stubFor("org:company-a:user:bob");

    const draftA = await alice.addItem({
      customerId: "cust-1",
      orderDate: "2026-12-05",
      productId: "prod-1",
      quantity: 2,
    });
    const draftB = await bob.addItem({
      customerId: "cust-1",
      orderDate: "2026-12-05",
      productId: "prod-2",
      quantity: 5,
    });

    expect(draftA.items).toEqual([{ productId: "prod-1", quantity: 2 }]);
    expect(draftB.items).toEqual([{ productId: "prod-2", quantity: 5 }]);
    expect(draftA.draftId).not.toBe(draftB.draftId);
  });

  it("never routes two companies' same user ID to one object", async () => {
    const companyA = stubFor("org:company-a:user:same-user");
    const companyB = stubFor("org:company-b:user:same-user");

    await companyA.addItem({ customerId: "cust-a", orderDate: "2026-12-05", productId: "prod-a", quantity: 1 });
    await companyB.addItem({ customerId: "cust-b", orderDate: "2026-12-05", productId: "prod-b", quantity: 1 });

    expect((await companyA.getDraft())?.customerId).toBe("cust-a");
    expect((await companyB.getDraft())?.customerId).toBe("cust-b");
  });

  it("counts truly simultaneous writes one at a time", async () => {
    const stub = stubFor("org:company-a:user:parallel");

    const results = await Promise.all(
      Array.from({ length: WRITE_LIMIT + 1 }, () => stub.checkRateLimit()),
    );

    expect(results.filter((result) => result.allowed)).toHaveLength(WRITE_LIMIT);
    expect(results.filter((result) => !result.allowed)).toHaveLength(1);
  });

  it("updates a product's quantity instead of duplicating the line", async () => {
    const stub = stubFor("org:company-a:user:carol");

    await stub.addItem({ customerId: "cust-1", orderDate: "2026-12-05", productId: "prod-1", quantity: 2 });
    const draft = await stub.addItem({
      customerId: "cust-1",
      orderDate: "2026-12-05",
      productId: "prod-1",
      quantity: 7,
    });

    expect(draft.items).toEqual([{ productId: "prod-1", quantity: 7 }]);
  });

  it("clears a draft", async () => {
    const stub = stubFor("org:company-a:user:dave");
    await stub.addItem({ customerId: "cust-1", orderDate: "2026-12-05", productId: "prod-1", quantity: 1 });

    await stub.clearDraft();

    expect(await stub.getDraft()).toBeNull();
  });

  it(`allows ${WRITE_LIMIT} writes per minute and rejects the next`, async () => {
    const stub = stubFor("org:company-a:user:rate");

    for (let i = 0; i < WRITE_LIMIT; i += 1) {
      expect((await stub.checkRateLimit()).allowed).toBe(true);
    }

    const denied = await stub.checkRateLimit();
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBeGreaterThan(0);
    expect(denied.retryAfterMs).toBeLessThanOrEqual(60_000);
  });

  it("resets the window once a minute has passed", async () => {
    const stub = stubFor("org:company-a:user:reset");

    await runInDurableObject(rawStub("org:company-a:user:reset"), async (_instance, state) => {
      await state.storage.put("rate", { windowStart: Date.now() - 61_000, count: WRITE_LIMIT });
    });

    expect((await stub.checkRateLimit()).allowed).toBe(true);
  });

  it("clears a draft that has been idle past the TTL", async () => {
    const stub = stubFor("org:company-a:user:expiring");
    await stub.addItem({ customerId: "cust-1", orderDate: "2026-12-05", productId: "prod-1", quantity: 1 });

    await runInDurableObject(rawStub("org:company-a:user:expiring"), async (instance, state) => {
      const draft = (await state.storage.get("draft")) as Record<string, unknown>;
      await state.storage.put("draft", { ...draft, updatedAt: Date.now() - DRAFT_TTL_MS - 1_000 });
      await instance.alarm();
    });

    expect(await stub.getDraft()).toBeNull();
  });

  it("reschedules the alarm instead of clearing a draft that changed after it was set", async () => {
    const stub = stubFor("org:company-a:user:rescheduled");
    await stub.addItem({ customerId: "cust-1", orderDate: "2026-12-05", productId: "prod-1", quantity: 1 });

    const afterwards = await runInDurableObject(
      rawStub("org:company-a:user:rescheduled"),
      async (instance, state) => {
        // The alarm fired 60 seconds after the last change, not a day after it.
        const draft = (await state.storage.get("draft")) as Record<string, unknown>;
        await state.storage.put("draft", { ...draft, updatedAt: Date.now() - 60_000 });
        await instance.alarm();
        return {
          draft: await state.storage.get("draft"),
          alarm: await state.storage.getAlarm(),
        };
      },
    );

    expect(afterwards.draft).not.toBeNull();
    // A full day after the last change, so the remaining silence still counts.
    expect(afterwards.alarm).toBeGreaterThan(Date.now());
  });
});
