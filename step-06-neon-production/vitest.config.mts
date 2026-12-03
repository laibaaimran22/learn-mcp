import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

/**
 * The Hyperdrive binding in wrangler.jsonc makes the Cloudflare test pool ask
 * for a local connection string before any test starts. The tests never open a
 * real connection (they inject a fake database), so a placeholder is enough;
 * when .dev.vars exists its value is used instead. Nothing is printed.
 */
function configureLocalHyperdrive() {
  const key = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
  try {
    const contents = readFileSync(new URL("./.dev.vars", import.meta.url), "utf8");
    for (const line of contents.split(/\r?\n/)) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
      if (match && match[1] === key && match[2].trim()) {
        process.env[key] = match[2].trim();
        return;
      }
    }
  } catch {
    // No .dev.vars on this machine: fall through to the placeholder.
  }
  process.env[key] ??= "postgresql://placeholder:placeholder@127.0.0.1:5432/postgres";
}

configureLocalHyperdrive();

export default defineConfig(async () => {
  const migrations = await readD1Migrations({ projectPath: process.cwd(), migrationsDir: "migrations" });
  return {
    define: { __D1_MIGRATIONS__: JSON.stringify(migrations) },
    plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
    test: { setupFiles: ["./test/setup.ts"] },
  };
});
