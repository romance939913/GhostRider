import Fastify from "fastify";
import type { Auth } from "./auth/auth.js";
import { requireUser } from "./auth/require-user.js";
import { authRoutes } from "./auth/routes.js";
import { type HealthDeps, healthRoutes } from "./routes/health.js";
import { meRoutes } from "./routes/me.js";

export interface AppDeps {
  health: HealthDeps;
  auth: Auth;
}

export function buildApp({ health, auth }: AppDeps) {
  const app = Fastify({ logger: process.env.NODE_ENV !== "test" });

  app.register(healthRoutes, health);
  app.register(authRoutes, { auth });

  // Everything registered in here needs a signed-in user.
  app.register(async (signedIn) => {
    signedIn.addHook("onRequest", requireUser(auth));
    signedIn.register(meRoutes);
  });

  return app;
}
