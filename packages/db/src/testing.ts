import { randomUUID } from "node:crypto";
import pg from "pg";
import { createDb } from "./client.js";
import { runMigrations } from "./migrate.js";

// Matches docker-compose.yml: `docker compose up -d postgres` is all it needs.
const DEFAULT_URL =
  "postgres://ghostrider:ghostrider@localhost:5432/ghostrider";

/**
 * A new, migrated database on a real Postgres, for one test file. Each file
 * gets its own, so files can run in parallel and dev data is never touched.
 */
export async function createTestDatabase() {
  const serverUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_URL;
  const name = `ghostrider_test_${randomUUID().replaceAll("-", "")}`;
  await runOnServer(serverUrl, `CREATE DATABASE ${name}`);

  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  await runMigrations(url.href);
  const pool = new pg.Pool({ connectionString: url.href });

  return {
    url: url.href,
    pool,
    db: createDb(pool),
    async drop() {
      await pool.end();
      await runOnServer(serverUrl, `DROP DATABASE ${name} WITH (FORCE)`);
    },
  };
}

export type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>;

async function runOnServer(url: string, statement: string) {
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
  } catch (cause) {
    throw new Error(
      "These tests need Postgres. Start it with `docker compose up -d postgres`, or set TEST_DATABASE_URL.",
      { cause },
    );
  }
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}
