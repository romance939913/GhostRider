import { fromNodeHeaders } from "better-auth/node";
import type { FastifyPluginAsync } from "fastify";
import { type Auth, CLIENT_IP_HEADER } from "./auth.js";

/**
 * The only Better Auth endpoints that are reachable. It has many more, and
 * most of its past vulnerabilities were in ones we don't use.
 */
const AUTH_ROUTES = [
  "/api/auth/sign-up/email",
  "/api/auth/sign-in/email",
  "/api/auth/sign-out",
];

export const authRoutes: FastifyPluginAsync<{ auth: Auth }> = async (
  app,
  { auth },
) => {
  for (const url of AUTH_ROUTES) {
    app.post(url, async (request, reply) => {
      const headers = fromNodeHeaders(request.headers);
      headers.set(CLIENT_IP_HEADER, request.ip);
      headers.delete("content-length"); // the body is serialized again below

      const response = await auth.handler(
        new Request(new URL(url, auth.options.baseURL), {
          method: "POST",
          headers,
          body: JSON.stringify(request.body ?? {}),
        }),
      );

      reply.code(response.status);
      for (const [name, value] of response.headers) {
        if (name !== "set-cookie") reply.header(name, value);
      }
      reply.header("set-cookie", response.headers.getSetCookie());
      return reply.send(await response.text());
    });
  }
};
