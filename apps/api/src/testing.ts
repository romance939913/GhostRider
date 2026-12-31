import { createTestDatabase } from "@ghostrider/db/testing";
import type { LightMyRequestResponse } from "fastify";
import { buildApp } from "./app.js";
import { createAuth } from "./auth/auth.js";

export const WEB_URL = "http://localhost:3000";

/** The whole API on its own database, for one test file. */
export async function createTestApp() {
  const { db, drop } = await createTestDatabase();
  const auth = createAuth(db, { secret: "s".repeat(32), webUrl: WEB_URL });
  const up = async () => {};
  const app = buildApp({
    health: { postgres: up, redis: up, version: "test" },
    auth,
    db,
  });
  return {
    app,
    auth,
    db,
    async close() {
      await app.close();
      await drop();
    },
  };
}

export type TestApp = Awaited<ReturnType<typeof createTestApp>>;

export function sessionCookie(response: LightMyRequestResponse) {
  const cookie = response.cookies.find((c) => c.name.includes("session_token"));
  if (!cookie) throw new Error(`no session cookie: ${response.body}`);
  // Sent back the way it came, still URL-encoded.
  return {
    ...cookie,
    header: `${cookie.name}=${encodeURIComponent(cookie.value)}`,
  };
}
