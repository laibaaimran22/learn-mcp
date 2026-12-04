/// <reference types="@cloudflare/vitest-plugin/types" />

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll } from "vitest";

declare const __D1_MIGRATIONS__: { name: string; queries: string[] }[];

beforeAll(async () => {
  await applyD1Migrations(env.DB, __D1_MIGRATIONS__);
});
