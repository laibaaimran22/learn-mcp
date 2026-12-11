import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import traverse from "@babel/traverse";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultSrc = path.resolve(scriptDir, "..", "src");
const sourceDirectory = process.env.ARCH_CHECK_SRC_DIR
  ? path.resolve(process.env.ARCH_CHECK_SRC_DIR)
  : defaultSrc;

function fail(message) {
  console.error(`Architecture check failed: ${message}`);
  process.exit(1);
}

let dirStat;
try {
  dirStat = await stat(sourceDirectory);
} catch (error) {
  fail(`source directory is missing or unreadable: ${sourceDirectory} (${error.code || error.message})`);
}
if (!dirStat.isDirectory()) {
  fail(`source path is not a directory: ${sourceDirectory}`);
}

let entries;
try {
  entries = await readdir(sourceDirectory, { withFileTypes: true });
} catch (error) {
  fail(`could not read source directory ${sourceDirectory}: ${error.code || error.message}`);
}

const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".ts"));
if (files.length === 0) {
  fail(`no TypeScript source files found in ${sourceDirectory}`);
}

const forbiddenInputFields = new Set(["orgId", "userId", "organizationId", "tenantId"]);
const allowedOrgKeyFiles = new Set(["tenant.ts", "confirmation.ts"]);
const violations = [];

function propertyName(node) {
  if (!node) return null;
  if (node.type === "Identifier") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return null;
}

for (const file of files) {
  let contents;
  try {
    contents = await readFile(path.join(sourceDirectory, file.name), "utf8");
  } catch (error) {
    fail(`could not read ${file.name}: ${error.code || error.message}`);
  }

  // Rule 1: only tenant.ts may establish tenant context via set_config.
  if (file.name !== "tenant.ts" && contents.includes("set_config")) {
    violations.push(`${file.name}: sets app.tenant_id outside tenant.ts`);
  }

  // Rule 2: only database.ts may import the PostgreSQL driver or build a client/pool.
  if (file.name !== "database.ts") {
    if (/from\s+["']pg["']/.test(contents) || /require\s*\(\s*["']pg["']\s*\)/.test(contents)) {
      violations.push(`${file.name}: imports the PostgreSQL driver outside database.ts`);
    }
    if (/\bnew\s+(Client|Pool)\s*\(/.test(contents)) {
      violations.push(`${file.name}: constructs a PostgreSQL client/pool outside database.ts`);
    }
  }

  // Rule 3: tenant-dependent KV/DO/cache keys must use tenant helpers.
  // confirmation.ts is a documented exception (NUL-separated confirmation bind key).
  if (!allowedOrgKeyFiles.has(file.name)) {
    if (/`org:[^`]*\$\{/.test(contents) || /["']org:["']\s*\+/.test(contents)) {
      violations.push(`${file.name}: builds an org:-prefixed key by hand instead of using tenant helpers`);
    }
  }

  // Rule 4 + Rule 7: AST-based checks on tool registrations and input schemas.
  let ast;
  try {
    ast = parse(contents, {
      sourceType: "module",
      plugins: ["typescript", "decorators-legacy"],
      errorRecovery: false,
    });
  } catch (error) {
    fail(`${file.name}: could not parse for architecture check: ${error.message}`);
  }

  try {
    traverse(ast, {
      Property(path) {
        const keyName = propertyName(path.node.key);
        if (!keyName || !forbiddenInputFields.has(keyName)) return;
        let parent = path.parentPath;
        while (parent) {
          if (parent.isProperty() && propertyName(parent.node.key) === "inputSchema") {
            violations.push(
              `${file.name}: input schema contains caller-supplied tenant identity field "${keyName}" (Rule 4)`,
            );
            return;
          }
          parent = parent.parentPath;
        }
      },
      CallExpression(path) {
        const callee = path.get("callee");
        let calleeName = null;
        if (callee.isIdentifier()) calleeName = callee.node.name;
        else if (callee.isMemberExpression()) calleeName = propertyName(callee.get("property").node);
        if (calleeName !== "registerTool" && calleeName !== "registerAppTool") return;

        const args = path.get("arguments");
        if (!Array.isArray(args) || args.length < 2) return;
        const config = args[1];
        if (!config || !config.isObjectExpression()) return;

        const toolNameNode = args[0];
        const toolName = toolNameNode && toolNameNode.isStringLiteral() ? toolNameNode.node.value : "<unknown>";

        let readOnlyHint = null;
        let hasScopeChallenge = false;
        for (const prop of config.get("properties")) {
          if (!prop.isObjectProperty()) continue;
          const key = propertyName(prop.get("key").node);
          if (key === "scopeChallenge") hasScopeChallenge = true;
          if (key === "annotations") {
            const ann = prop.get("value");
            if (ann.isObjectExpression()) {
              for (const ap of ann.get("properties")) {
                if (!ap.isObjectProperty()) continue;
                if (propertyName(ap.get("key").node) === "readOnlyHint") {
                  const v = ap.get("value");
                  if (v.isBooleanLiteral()) readOnlyHint = v.node.value;
                }
              }
            }
          }
        }

        // Rule 7: every write tool (readOnlyHint: false) must declare a scope.
        // create_order is a documented temporary exception (sealed confirmation-token flow).
        if (readOnlyHint === false && !hasScopeChallenge && toolName !== "create_order") {
          violations.push(
            `${file.name}: write tool "${toolName}" is missing a scopeChallenge (Rule 7)`,
          );
        }
      },
    });
  } catch (error) {
    fail(`${file.name}: architecture AST traversal failed: ${error.message}`);
  }

  // Existing checks.
  if (contents.includes("DATABASE_URL")) {
    violations.push(`${file.name}: references the owner DATABASE_URL`);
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
