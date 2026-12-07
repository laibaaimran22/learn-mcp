import { readdir, readFile } from "node:fs/promises";

/**
 * Architecture guard: the tenant boundary must stay in one place.
 * Run with `npm run check:architecture`.
 */
const sourceDirectory = new URL("../src/", import.meta.url);
const entries = await readdir(sourceDirectory, { withFileTypes: true });
const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".ts"));
const violations = [];

for (const file of files) {
  const contents = await readFile(new URL(file.name, sourceDirectory), "utf8");

  if (file.name !== "tenant.ts" && contents.includes("set_config")) {
    violations.push(`${file.name}: sets app.tenant_id outside tenant.ts`);
  }
  if (contents.includes("DATABASE_URL")) {
    violations.push(`${file.name}: references the owner DATABASE_URL`);
  }
  if (/new\s+Pool\s*\(/.test(contents)) {
    violations.push(`${file.name}: creates a global PostgreSQL Pool`);
  }
  if (/\bENABLE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(contents)) {
    violations.push(`${file.name}: changes row-level security at run time`);
  }
}

if (violations.length > 0) {
  console.error("Architecture check failed:");
  for (const violation of violations) console.error(` - ${violation}`);
  process.exit(1);
}

console.log(`Architecture check passed (${files.length} source files).`);
