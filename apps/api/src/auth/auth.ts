import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import {
  accounts,
  type Db,
  sessions,
  users,
  verifications,
} from "@ghostrider/db";
import { betterAuth } from "better-auth";

export interface AuthOptions {
  /** Signs the session cookie. Changing it signs everyone out. */
  secret: string;
  /** Where the browser sees the app: the only origin that may sign in. */
  webUrl: string;
}

/** Set by us from the connection, never taken from the client. */
export const CLIENT_IP_HEADER = "x-ghostrider-client-ip";

/** Better Auth's names for our tables. */
export const AUTH_SCHEMA = {
  user: users,
  session: sessions,
  account: accounts,
  verification: verifications,
};

/** Email and password only, with sessions in Postgres. See ADR-008. */
export function createAuth(db: Db, { secret, webUrl }: AuthOptions) {
  return betterAuth({
    secret,
    baseURL: webUrl,
    basePath: "/api/auth",
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: AUTH_SCHEMA,
      // Signing up writes a user, an account and a session: all or none.
      transaction: true,
    }),
    emailAndPassword: { enabled: true },
    advanced: {
      // Better Auth turns these off when NODE_ENV is "test". Keep them on, so
      // the tests see what production does.
      disableCSRFCheck: false,
      disableOriginCheck: false,
      database: { generateId: false }, // Postgres makes them (UUIDv7)
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
