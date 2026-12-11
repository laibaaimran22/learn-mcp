import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-ignore
const { checkSourceDirectory } = await import("../scripts/check-architecture.mjs") as any;

function makeTempSrc(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "arch-check-"));
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(dir, name), content, "utf8");
  }
  return dir;
}

function cleanup(dir: string) {
  rmSync(dir, { recursive: true, force: true });
}

describe("check-architecture", () => {
  it("passes on a clean source tree", async () => {
    const dir = makeTempSrc({
      "tenant.ts": "export function set_config() {}\n",
      "database.ts": "import { Client } from \"pg\";\nexport const c = new Client();\n",
      "business-tools.ts": 'server.registerTool("create_purchase_order", { annotations: { readOnlyHint: false }, }, async () => {});\n',
    });
    try {
      const { violations } = await checkSourceDirectory(dir);
      expect(violations).toEqual([]);
    } finally {
      cleanup(dir);
    }
  });

  it("Rule 1: flags set_config outside tenant.ts", async () => {
    const dir = makeTempSrc({
      "tenant.ts": "export const x = 1;\n",
      "other.ts": "set_config('app.tenant_id', 'x');\n",
    });
    try {
      const { violations } = await checkSourceDirectory(dir);
      expect(violations.some((v: any) => v.includes("sets app.tenant_id outside tenant.ts"))).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it("Rule 2: flags pg import outside database.ts", async () => {
    const dir = makeTempSrc({
      "tenant.ts": "export const x = 1;\n",
      "bad.ts": "import { Pool } from \"pg\";\n",
    });
    try {
      const { violations } = await checkSourceDirectory(dir);
      expect(violations.some((v: any) => v.includes("imports the PostgreSQL driver outside database.ts"))).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it("Rule 2: flags Client/Pool construction outside database.ts", async () => {
    const dir = makeTempSrc({
      "tenant.ts": "export const x = 1;\n",
      "bad.ts": "const c = new Client();\n",
    });
    try {
      const { violations } = await checkSourceDirectory(dir);
      expect(violations.some((v: any) => v.includes("constructs a PostgreSQL client/pool outside database.ts"))).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it("Rule 3: flags manually constructed org keys", async () => {
    const dir = makeTempSrc({
      "tenant.ts": "export const x = 1;\n",
      "bad.ts": "const key = `org:${orgId}:x`;\n",
    });
    try {
      const { violations } = await checkSourceDirectory(dir);
      expect(violations.some((v: any) => v.includes("builds an org:-prefixed key by hand"))).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it("Rule 4: flags tenant identity field in inputSchema (top level)", async () => {
    const dir = makeTempSrc({
      "tenant.ts": "export const x = 1;\n",
      "tools.ts": 'server.registerTool("t", { inputSchema: z.object({ orgId: z.string() }) }, async () => {});\n',
    });
    try {
      const { violations } = await checkSourceDirectory(dir);
      expect(violations.some((v: any) => v.includes("input schema contains caller-supplied tenant identity field \"orgId\""))).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it("Rule 4: flags tenant identity field in nested z.object()", async () => {
    const dir = makeTempSrc({
      "tenant.ts": "export const x = 1;\n",
      "tools.ts": 'server.registerTool("t", { inputSchema: z.object({ nested: z.object({ userId: z.string() }) }) }, async () => {});\n',
    });
    try {
      const { violations } = await checkSourceDirectory(dir);
      expect(violations.some((v: any) => v.includes("input schema contains caller-supplied tenant identity field \"userId\""))).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it("Rule 7: flags write tool without scopeChallenge", async () => {
    const dir = makeTempSrc({
      "tenant.ts": "export const x = 1;\n",
      "tools.ts": 'server.registerTool("do_thing", { annotations: { readOnlyHint: false } }, async () => {});\n',
    });
    try {
      const { violations } = await checkSourceDirectory(dir);
      expect(violations.some((v: any) => v.includes("write tool \"do_thing\" is missing a scopeChallenge"))).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it("create_purchase_order is a documented exception to Rule 7", async () => {
    const dir = makeTempSrc({
      "tenant.ts": "export const x = 1;\n",
      "tools.ts": 'server.registerTool("create_purchase_order", { annotations: { readOnlyHint: false } }, async () => {});\n',
    });
    try {
      const { violations } = await checkSourceDirectory(dir);
      expect(violations.some((v: any) => v.includes("create_purchase_order"))).toBe(false);
    } finally {
      cleanup(dir);
    }
  });

  it("throws on missing source directory", async () => {
    const missing = path.join(tmpdir(), "does-not-exist-arch-check");
    await expect(checkSourceDirectory(missing)).rejects.toThrow(/source directory is missing or unreadable/);
  });

  it("throws on empty source directory", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "arch-empty-"));
    try {
      await expect(checkSourceDirectory(dir)).rejects.toThrow(/no TypeScript source files found/);
    } finally {
      cleanup(dir);
    }
  });
});
