import { z } from "zod";

/** What an error response from the API looks like. Auth routes match it too. */
export const ApiError = z.object({
  /** For code to check, e.g. "UNAUTHORIZED". */
  code: z.string(),
  /** For people. */
  message: z.string(),
});
export type ApiError = z.infer<typeof ApiError>;

/** GET /api/me: who is signed in. */
export const CurrentUser = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
});
export type CurrentUser = z.infer<typeof CurrentUser>;
