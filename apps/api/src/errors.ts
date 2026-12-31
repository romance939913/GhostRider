import type { ApiError } from "@ghostrider/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

/** Throw this from a route to answer with a specific error. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const notFound = (what: string) =>
  new HttpError(404, "NOT_FOUND", `${what} not found`);

/** Checks a request body, answering 400 with what's wrong if it's invalid. */
export function parseBody<T extends z.ZodType>(
  schema: T,
  body: unknown,
): z.output<T> {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  throw new HttpError(400, "INVALID_REQUEST", z.prettifyError(result.error));
}

/** Makes every error an ApiError, including Fastify's own. */
export function handleErrors(app: FastifyInstance) {
  app.setNotFoundHandler((request, reply) => {
    const body: ApiError = {
      code: "NOT_FOUND",
      message: `No route ${request.method} ${request.url}`,
    };
    return reply.code(404).send(body);
  });

  app.setErrorHandler<Error & { statusCode?: number; code?: string }>(
    (error, request, reply) => {
      const { statusCode = 500 } = error;
      if (statusCode >= 500) {
        // Details can hold SQL or secrets: for the log, not the response.
        request.log.error({ err: error }, "request failed");
        const body: ApiError = {
          code: "INTERNAL_ERROR",
          message: "Something went wrong",
        };
        return reply.code(500).send(body);
      }
      const body: ApiError = {
        code: error.code ?? "BAD_REQUEST",
        message: error.message,
      };
      return reply.code(statusCode).send(body);
    },
  );
}
