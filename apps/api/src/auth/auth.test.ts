import { accounts, eq, sessions, users } from "@ghostrider/db";
import { createTestDatabase, type TestDatabase } from "@ghostrider/db/testing";
import { ApiError, CurrentUser, newRunId } from "@ghostrider/shared";
import { getAuthTables } from "better-auth/db";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { AUTH_SCHEMA, type Auth, createAuth } from "./auth.js";

const WEB_URL = "http://localhost:3000";
const PASSWORD = "correct horse battery";
const DAY_MS = 24 * 60 * 60 * 1000;

let test: TestDatabase;
let auth: Auth;
let app: FastifyInstance;

beforeAll(async () => {
  test = await createTestDatabase();
  auth = createAuth(test.db, { secret: "s".repeat(32), webUrl: WEB_URL });
  const up = async () => {};
  app = buildApp({
    health: { postgres: up, redis: up, version: "test" },
    auth,
  });
});

afterAll(async () => {
  await app?.close();
  await test?.drop();
});

const newEmail = () => `${newRunId()}@example.com`;

/** A request as a browser on the web app would send it. */
function post(url: string, payload: object = {}, headers = {}) {
  return app.inject({
    method: "POST",
    url,
    payload,
    headers: { origin: WEB_URL, ...headers },
  });
}

const signUp = (email: string, password = PASSWORD) =>
  post("/api/auth/sign-up/email", { name: "Ada", email, password });

const signIn = (email: string, password = PASSWORD, headers = {}) =>
  post("/api/auth/sign-in/email", { email, password }, headers);

const getMe = (cookie?: string) =>
  app.inject({ url: "/api/me", headers: cookie ? { cookie } : {} });

function sessionCookie(response: LightMyRequestResponse) {
  const cookie = response.cookies.find((c) => c.name.includes("session_token"));
  if (!cookie) throw new Error(`no session cookie: ${response.body}`);
  // Sent back the way it came, still URL-encoded.
  return {
    ...cookie,
    header: `${cookie.name}=${encodeURIComponent(cookie.value)}`,
  };
}

/** Moves when a user's sessions expire. */
async function expireIn(email: string, ms: number) {
  const [user] = await test.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email));
  if (!user) throw new Error(`no user ${email}`);
  await test.db
    .update(sessions)
    .set({ expiresAt: new Date(Date.now() + ms) })
    .where(eq(sessions.userId, user.id));
}

describe("signing up", () => {
  it("signs the new user in", async () => {
    const email = newEmail();
    const response = await signUp(email);
    expect(response.statusCode).toBe(200);

    const me = await getMe(sessionCookie(response).header);
    expect(me.statusCode).toBe(200);
    expect(CurrentUser.parse(me.json())).toMatchObject({ name: "Ada", email });
  });

  it("uses a cookie that scripts and other sites can't", async () => {
    const cookie = sessionCookie(await signUp(newEmail()));
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax" });
  });

  it("stores a hash, not the password", async () => {
    const email = newEmail();
    await signUp(email);
    const [row] = await test.db
      .select({ password: accounts.password })
      .from(accounts)
      .innerJoin(users, eq(users.id, accounts.userId))
      .where(eq(users.email, email));
    expect(row?.password).toBeTruthy();
    expect(row?.password).not.toContain(PASSWORD);
  });

  it("rejects an email that's taken, whatever its case", async () => {
    const email = newEmail();
    await signUp(email);
    const response = await signUp(email.toUpperCase());
    expect(response.statusCode).toBe(422);
    expect(ApiError.safeParse(response.json()).success).toBe(true);
  });

  it("rejects a short password", async () => {
    expect((await signUp(newEmail(), "short")).statusCode).toBe(400);
  });
});

describe("signing in", () => {
  it("works with the right password only", async () => {
    const email = newEmail();
    await signUp(email);
    expect((await signIn(email)).statusCode).toBe(200);
    expect((await signIn(email, "wrong password")).statusCode).toBe(401);
  });

  it("doesn't reveal whether an account exists", async () => {
    const email = newEmail();
    await signUp(email);
    const wrongPassword = await signIn(email, "wrong password");
    const noAccount = await signIn(newEmail());
    expect(noAccount.statusCode).toBe(wrongPassword.statusCode);
    expect(noAccount.json()).toEqual(wrongPassword.json());
  });

  it("rejects requests from another site", async () => {
    const email = newEmail();
    const cookie = sessionCookie(await signUp(email)).header;
    const response = await signIn(email, PASSWORD, {
      cookie,
      origin: "https://evil.example",
    });
    expect(response.statusCode).toBe(403);
  });

  it("records the connection's address, not one the client made up", async () => {
    const email = newEmail();
    await signUp(email);
    const response = await signIn(email, PASSWORD, {
      "x-forwarded-for": "6.6.6.6",
      "x-ghostrider-client-ip": "6.6.6.6",
    });
    const [row] = await test.db
      .select({ ip: sessions.ipAddress })
      .from(sessions)
      .where(eq(sessions.token, response.json().token));
    expect(row?.ip).toBe("127.0.0.1");
  });
});

describe("a session", () => {
  it("is needed for routes behind requireUser", async () => {
    const response = await getMe();
    expect(response.statusCode).toBe(401);
    expect(ApiError.parse(response.json()).code).toBe("UNAUTHORIZED");
  });

  it("can't be forged", async () => {
    const { name, value } = sessionCookie(await signUp(newEmail()));
    const token = value.split(".")[0];
    expect((await getMe(`${name}=${token}.forged`)).statusCode).toBe(401);
  });

  it("stops working after signing out, even for a copied cookie", async () => {
    const cookie = sessionCookie(await signUp(newEmail())).header;
    const response = await post("/api/auth/sign-out", {}, { cookie });
    expect(response.statusCode).toBe(200);
    expect((await getMe(cookie)).statusCode).toBe(401);
  });

  it("expires", async () => {
    const email = newEmail();
    const cookie = sessionCookie(await signUp(email)).header;
    await expireIn(email, -1000);
    expect((await getMe(cookie)).statusCode).toBe(401);
  });

  it("is extended by use, along with its cookie", async () => {
    const email = newEmail();
    const cookie = sessionCookie(await signUp(email)).header;
    expect((await getMe(cookie)).cookies).toEqual([]);

    // Sessions last 7 days and are extended after 1: this one is 5 days old.
    await expireIn(email, 2 * DAY_MS);
    const response = await getMe(cookie);
    expect(response.statusCode).toBe(200);
    expect(sessionCookie(response).maxAge).toBe((7 * DAY_MS) / 1000);
  });
});

describe("Better Auth", () => {
  it("only answers on the endpoints we use", async () => {
    for (const path of [
      "get-session",
      "update-user",
      "request-password-reset",
    ]) {
      expect((await post(`/api/auth/${path}`)).statusCode).toBe(404);
    }
  });

  it("finds every column it needs in our tables", () => {
    for (const [model, { fields }] of Object.entries(
      getAuthTables(auth.options),
    )) {
      const table = AUTH_SCHEMA[model as keyof typeof AUTH_SCHEMA];
      const missing = Object.keys(fields).filter((name) => !(name in table));
      expect(missing, model).toEqual([]);
    }
  });
});
