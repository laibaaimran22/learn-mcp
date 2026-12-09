import { readFile, writeFile } from "node:fs/promises";

/**
 * Builds the connector connection strings from the owner connection strings
 * already in .dev.vars, so a password never has to be typed, pasted or printed.
 *
 * Reads:
 *   MIGRATION_DATABASE_URL              owner URL, step-07-dev
 *   PRODUCTION_MIGRATION_DATABASE_URL   owner URL, step-07
 *   ENTERPRISE_MIGRATION_DATABASE_URL   owner URL, step-07-enterprise
 *   CONNECTOR_DB_PASSWORD               created by `npm run db:role`
 *
 * Writes:
 *   CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE             dev
 *   CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE  enterprise
 *   PRODUCTION_CONNECTOR_DATABASE_URL                                    production
 *   ENTERPRISE_CONNECTOR_DATABASE_URL                                    enterprise
 */
const DEV_VARS = new URL("../.dev.vars", import.meta.url);
const ROLE = "stockroom_connector";

function readKey(contents, key) {
  const line = contents.split(/\r?\n/).find((entry) => entry.startsWith(`${key}=`));
  return line ? line.slice(key.length + 1).trim() : "";
}

function setKey(contents, key, value) {
  const pattern = new RegExp(`^${key}=.*$`, "m");
  if (pattern.test(contents)) return contents.replace(pattern, `${key}=${value}`);
  return `${contents.replace(/\s*$/, "")}\n${key}=${value}\n`;
}

function withConnectorRole(ownerUrl, password) {
  const parsed = new URL(ownerUrl);
  parsed.username = ROLE;
  parsed.password = password;
  return parsed.toString();
}

let contents = await readFile(DEV_VARS, "utf8");
const password = readKey(contents, "CONNECTOR_DB_PASSWORD");
if (!password) {
  throw new Error("CONNECTOR_DB_PASSWORD is empty. Run `npm run db:role` first.");
}

const devOwner = readKey(contents, "MIGRATION_DATABASE_URL");
const productionOwner = readKey(contents, "PRODUCTION_MIGRATION_DATABASE_URL");
const stagingOwner = readKey(contents, "STAGING_MIGRATION_DATABASE_URL");
const enterpriseOwner = readKey(contents, "ENTERPRISE_MIGRATION_DATABASE_URL");

if (!devOwner) {
  throw new Error("MIGRATION_DATABASE_URL is empty. Paste the step-07-dev owner connection string.");
}

contents = setKey(contents, "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE", withConnectorRole(devOwner, password));
console.log("Dev connector URL written (not printed).");

if (productionOwner) {
  contents = setKey(contents, "PRODUCTION_CONNECTOR_DATABASE_URL", withConnectorRole(productionOwner, password));
  console.log("Production connector URL written (not printed).");
} else {
  console.log("PRODUCTION_MIGRATION_DATABASE_URL is empty: production connector URL skipped.");
}

if (stagingOwner) {
  contents = setKey(contents, "STAGING_CONNECTOR_DATABASE_URL", withConnectorRole(stagingOwner, password));
  console.log("Staging connector URL written (not printed).");
} else {
  console.log("STAGING_MIGRATION_DATABASE_URL is empty: staging connector URL skipped.");
}

if (enterpriseOwner) {
  const enterpriseConnector = withConnectorRole(enterpriseOwner, password);
  contents = setKey(contents, "ENTERPRISE_CONNECTOR_DATABASE_URL", enterpriseConnector);
  // Used by `wrangler dev` so the enterprise binding has a local database too.
  contents = setKey(
    contents,
    "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE",
    enterpriseConnector,
  );
  console.log("Enterprise connector URLs written (not printed).");
} else {
  console.log("ENTERPRISE_MIGRATION_DATABASE_URL is empty: enterprise connector URLs skipped.");
}

await writeFile(DEV_VARS, contents);
console.log("Only the role name changed on each URL; no credential was displayed.");
