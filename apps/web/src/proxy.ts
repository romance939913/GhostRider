import { type NextRequest, NextResponse } from "next/server";

/**
 * Sends /api/* on to the API, so the browser only ever talks to one origin:
 * the session cookie just works, and there's no CORS to configure.
 *
 * Not `rewrites` in next.config.ts: those are fixed at build time, and the
 * API's address is only known when the container starts.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const api = process.env.API_URL ?? "http://localhost:4000";
  return NextResponse.rewrite(new URL(`${pathname}${search}`, api));
}

export const config = { matcher: "/api/:path*" };
