import { z } from "zod";

/**
 * Network: which requests a step makes, and which of them a replay expects
 * to succeed (e.g. "POST /api/signup").
 */

/** Request types worth recording: a page load, or the page calling an API. */
export const RecordedResourceType = z.enum(["document", "fetch", "xhr"]);

/** A request the page made during a step of a recording. */
export const RecordedRequest = z.object({
  method: z.string().min(1),
  /** Without its query string or fragment, which can hold tokens and personal data. */
  url: z.string().min(1),
  resourceType: RecordedResourceType,
  /** The HTTP status; 0 when no response came back (blocked, offline, ...). */
  status: z.int().min(0).max(999),
});
export type RecordedRequest = z.infer<typeof RecordedRequest>;

/**
 * A request a compiled step must make, answered with a success (any status
 * below 400, so a redirect after a form post counts).
 */
export const ExpectedResponse = z.object({
  method: z.string().regex(/^[A-Z]+$/),
  /** A URL pattern from urlPattern(): "*" stands for one path segment. */
  url: z.string().min(1),
});
export type ExpectedResponse = z.infer<typeof ExpectedResponse>;

/** Methods that only read. Their requests are too noisy to assert on. */
export const SAFE_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "HEAD",
  "OPTIONS",
]);

/**
 * Path segments that change from run to run: numbers, UUIDs and other long
 * IDs. "/api/orders/8213/items" and "/api/orders/8214/items" are the same
 * endpoint.
 */
function isId(segment: string): boolean {
  return (
    /^\d+$/.test(segment) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      segment,
    ) ||
    (segment.length >= 16 &&
      /\d/.test(segment) &&
      /^[A-Za-z0-9_-]+$/.test(segment))
  );
}

/** "https://a.test/api/orders/8213?x=1" → "https://a.test/api/orders/*" */
export function urlPattern(url: string): string {
  const parsed = new URL(url);
  const path = parsed.pathname
    .split("/")
    .map((segment) => (isId(segment) ? "*" : segment))
    .join("/");
  return `${parsed.origin}${path}`;
}

/** Does `url` (query string ignored) match a pattern from urlPattern()? */
export function matchesUrlPattern(pattern: string, url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/]+/i.exec(pattern)?.[0];
  if (origin === undefined || origin.toLowerCase() !== parsed.origin) {
    return false;
  }

  const wanted = pattern.slice(origin.length).split("/");
  const actual = parsed.pathname.split("/");
  return (
    wanted.length === actual.length &&
    wanted.every((segment, i) => segment === "*" || segment === actual[i])
  );
}

/**
 * Same site, roughly: the same host, or sibling subdomains such as
 * app.example.com and api.example.com. Requests to other sites (analytics,
 * payment providers) aren't the journey's to assert on.
 */
export function isSameSite(a: string, b: string): boolean {
  let hostA: string;
  let hostB: string;
  try {
    hostA = new URL(a).hostname;
    hostB = new URL(b).hostname;
  } catch {
    return false;
  }
  if (hostA === hostB) return true;
  const parent = (host: string) => host.split(".").slice(1).join(".");
  const shared = parent(hostA);
  return shared.includes(".") && shared === parent(hostB);
}
