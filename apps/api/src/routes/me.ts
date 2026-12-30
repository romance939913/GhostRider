import type { FastifyPluginAsync } from "fastify";
import { currentUser } from "../auth/require-user.js";

export const meRoutes: FastifyPluginAsync = async (app) => {
  app.get("/api/me", async (request) => currentUser(request));
};
