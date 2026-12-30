import type { ApiError, CurrentUser } from "@ghostrider/shared";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyRequest, onRequestAsyncHookHandler } from "fastify";
import type { Auth } from "./auth.js";

const usersByRequest = new WeakMap<FastifyRequest, CurrentUser>();

/** A hook that answers 401 unless the request comes from a signed-in user. */
export function requireUser(auth: Auth): onRequestAsyncHookHandler {
  return async (request, reply) => {
    const { response: session, headers } = await auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
      returnHeaders: true,
    });

    // Using a session extends it, about once a day. The browser has to hear
    // about that too, or its cookie runs out while the session lives on.
    const cookies = headers.getSetCookie();
    if (cookies.length > 0) reply.header("set-cookie", cookies);

    if (!session) {
      const body: ApiError = {
        code: "UNAUTHORIZED",
        message: "Sign in to continue",
      };
      return reply.code(401).send(body);
    }
    const { id, name, email } = session.user;
    usersByRequest.set(request, { id, name, email });
  };
}

/** Who sent this request. Only works on routes behind `requireUser`. */
export function currentUser(request: FastifyRequest): CurrentUser {
  const user = usersByRequest.get(request);
  if (!user) throw new Error(`${request.url} isn't behind requireUser`);
  return user;
}
