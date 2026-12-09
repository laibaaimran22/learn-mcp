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
const HYPERDRIVE_LOCAL_KEYS = [
  "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE",
  "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE",
] as const;

function configureLocalHyperdrive() {
  let contents = "";
  try {
    contents = readFileSync(new URL("./.dev.vars", import.meta.url), "utf8");
  } catch {
    // No .dev.vars on this machine: use the placeholders below.
  }

  const fromFile = new Map<string, string>();
  for (const line of contents.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match && match[2].trim()) fromFile.set(match[1], match[2].trim());
  }

  // Every declared Hyperdrive binding needs a local connection string before
  // the test pool starts. The routing tests only compare the two values, so a
  // distinct placeholder per binding is enough when .dev.vars is absent.
  for (const key of HYPERDRIVE_LOCAL_KEYS) {
    const fallbackName = key.endsWith("_ENTERPRISE") ? "enterprise" : "shared";
    process.env[key] ??=
      fromFile.get(key) ?? `postgresql://placeholder:placeholder@127.0.0.1:5432/${fallbackName}`;
  }
}

configureLocalHyperdrive();

export default defineConfig(async () => {
  const migrations = await readD1Migrations({ projectPath: process.cwd(), migrationsDir: "migrations" });
  return {
    define: { __D1_MIGRATIONS__: JSON.stringify(migrations), __TEST_EMBEDDER__: true },
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.jsonc" },
        // Tests need a key to seal and open the order confirmation token. This
        // value is local to the test run and never reaches a deployment.
        miniflare: { bindings: { BETTER_AUTH_SECRET: "step-09-test-confirmation-secret", CONFIRMATION_HMAC_SECRET: "step-17-test-confirmation-hmac-secret-32bytes!!" } },
      }),
    ],
    test: {
      setupFiles: ["./test/setup.ts"],
      // The Cloudflare pool's module fallback can race when two worker test
      // files are transformed at once, resolving inlined widget HTML one
      // directory too high. Running files one at a time avoids the race; the
      // Durable Object tests are fast, so the cost is small.
      fileParallelism: false,
    },
  };
});
