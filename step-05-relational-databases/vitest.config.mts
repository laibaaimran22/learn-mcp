import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations({ projectPath: process.cwd(), migrationsDir: "migrations" });
  return {
    define: { __D1_MIGRATIONS__: JSON.stringify(migrations) },
    plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
    test: { setupFiles: ["./test/setup.ts"] },
  };
});
