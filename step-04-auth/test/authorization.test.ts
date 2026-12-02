import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { contentText, createTestUser, responseBody, structuredContent, toolCall } from "./helpers";

async function createNote(token: string, title: string, body: string) {
  const response = await toolCall(token, "create_note", { title, body });
  if (response.status !== 200) {
    throw new Error(`create_note returned ${response.status}: ${await response.text()}`);
  }
  return response;
}

function noteIdFrom(body: unknown): string {
  const structured = structuredContent(body);
  const note = structured?.note;
  if (typeof note !== "object" || note === null || !("id" in note) || typeof note.id !== "string") {
    throw new Error("create_note response did not include a structured note ID.");
  }
  return note.id;
}

describe("Step 04 authorization", () => {
  it("lets authenticated User A create and read their own note", async () => {
    const userA = await createTestUser();
    const title = `Private note ${crypto.randomUUID()}`;
    const created = await createNote(userA.token, title, "Only User A should read this.");
    const noteId = noteIdFrom(await responseBody(created));

    const read = await toolCall(userA.token, "get_note", { id: noteId });
    expect(read.status).toBe(200);
    expect(await read.text()).toContain("Only User A should read this.");
  });

  it("does not let User B read User A's note", async () => {
    const userA = await createTestUser();
    const userB = await createTestUser();
    const created = await createNote(userA.token, "A private note", "A-only body.");
    const noteId = noteIdFrom(await responseBody(created));

    const read = await toolCall(userB.token, "get_note", { id: noteId });
    const result = contentText(await responseBody(read));
    expect(result).toContain(`No note with id "${noteId}"`);
    expect(result).not.toContain("A-only body.");
  });

  it("does not let User B delete User A's note", async () => {
    const userA = await createTestUser();
    const userB = await createTestUser();
    const created = await createNote(userA.token, "Protected note", "Still belongs to A.");
    const noteId = noteIdFrom(await responseBody(created));

    const deniedDelete = await toolCall(userB.token, "delete_note", { id: noteId });
    expect(contentText(await responseBody(deniedDelete))).toContain(`No note with id "${noteId}"`);

    const stillReadable = await toolCall(userA.token, "get_note", { id: noteId });
    expect(await stillReadable.text()).toContain("Still belongs to A.");
  });

  it("lists only notes in the authenticated organization and user namespace", async () => {
    const userA = await createTestUser();
    const userB = await createTestUser();
    const titleA = `A-${crypto.randomUUID()}`;
    const titleB = `B-${crypto.randomUUID()}`;
    await createNote(userA.token, titleA, "A body");
    await createNote(userB.token, titleB, "B body");

    const listedA = await toolCall(userA.token, "list_notes");
    const listedB = await toolCall(userB.token, "list_notes");
    const textA = await listedA.text();
    const textB = await listedB.text();
    expect(textA).toContain(titleA);
    expect(textA).not.toContain(titleB);
    expect(textB).toContain(titleB);
    expect(textB).not.toContain(titleA);
  });

  it("lets an authenticated admin list members of their organization", async () => {
    const admin = await createTestUser();
    const response = await toolCall(admin.token, "list_company_members");

    expect(response.status).toBe(200);
    const bodyText = await response.text();
    expect(bodyText).toContain(admin.email);
    expect(bodyText).toContain("admin");
  });

  it("denies an authenticated normal member with a 403-style error", async () => {
    const member = await createTestUser();
    await env.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?")
      .bind(member.organizationId, member.id)
      .run();

    const response = await toolCall(member.token, "list_company_members");
    const bodyText = await response.text();
    expect(response.status).toBe(200);
    expect(bodyText).toContain("403 Forbidden");
    expect(bodyText).toContain("FORBIDDEN");
  });

  it("rejects unauthenticated /mcp requests", async () => {
    const response = await toolCall(undefined, "list_notes");
    expect(response.status).toBe(401);
  });

  it("stores note KV entries under the exact organization and user key format", async () => {
    const user = await createTestUser();
    const created = await createNote(user.token, "Key format note", "Check the exact namespace.");
    const noteId = noteIdFrom(await responseBody(created));
    const expectedKey = `org:${user.organizationId}:user:${user.id}:note:${noteId}`;

    const listed = await env.NOTES.list({ prefix: `org:${user.organizationId}:user:${user.id}:note:` });
    expect(listed.keys.map((key) => key.name)).toContain(expectedKey);
    expect(listed.keys.map((key) => key.name)).not.toContain(`note:${noteId}`);
  });
});
