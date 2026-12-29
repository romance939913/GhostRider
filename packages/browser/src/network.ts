import {
  type ExpectedResponse,
  matchesUrlPattern,
  type RecordedRequest,
  RecordedResourceType,
  RUN_ID_PLACEHOLDER,
  redactValues,
  SAFE_METHODS,
} from "@ghostrider/shared";
import type { Page, Request, Response } from "playwright";

const MAX_RECORDED_REQUESTS = 50;
const POLL_MS = 100;
/** How long to wait for answers after the action. Slower ones are left out. */
const ANSWER_TIMEOUT_MS = 3_000;

/**
 * Runs `act` and records the page loads and API calls that start while it
 * runs, or right after. Requests still waiting for an answer a few seconds
 * later are left out: too slow to count on.
 */
export async function recordRequests<T>(
  page: Page,
  act: () => Promise<T>,
  options: { secrets?: Record<string, string>; runId?: string } = {},
): Promise<{ result: T; requests: RecordedRequest[] }> {
  const started: Request[] = [];
  const finished = new Map<Request, number>();
  const onRequest = (request: Request) => {
    if (RecordedResourceType.safeParse(request.resourceType()).success) {
      started.push(request);
    }
  };
  const onResponse = (response: Response) => {
    finished.set(response.request(), response.status());
  };
  const onFailed = (request: Request) => {
    finished.set(request, 0);
  };

  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfailed", onFailed);
  try {
    const result = await act();
    // A click handler may send its request a moment after the click.
    await page.waitForTimeout(POLL_MS);
    const deadline = Date.now() + ANSWER_TIMEOUT_MS;
    while (
      started.some((request) => !finished.has(request)) &&
      Date.now() < deadline &&
      !page.isClosed()
    ) {
      await page.waitForTimeout(POLL_MS);
    }

    const secrets = [
      ...Object.entries(options.secrets ?? {}).map(([name, value]) => ({
        value,
        replacement: `{{secrets.${name}}}`,
      })),
      ...(options.runId === undefined
        ? []
        : [{ value: options.runId, replacement: RUN_ID_PLACEHOLDER }]),
    ];
    const requests = started.flatMap((request): RecordedRequest[] => {
      const status = finished.get(request);
      if (status === undefined) return [];
      return [
        {
          method: request.method(),
          url: redactValues(withoutQuery(request.url()), secrets),
          resourceType: RecordedResourceType.parse(request.resourceType()),
          status,
        },
      ];
    });
    return { result, requests: keepMostUseful(requests) };
  } finally {
    page.off("request", onRequest);
    page.off("response", onResponse);
    page.off("requestfailed", onFailed);
  }
}

/** At most MAX_RECORDED_REQUESTS, keeping every request that changes something. */
function keepMostUseful(requests: RecordedRequest[]): RecordedRequest[] {
  if (requests.length <= MAX_RECORDED_REQUESTS) return requests;
  const changes = requests.filter((r) => !SAFE_METHODS.has(r.method));
  let readsLeft = Math.max(0, MAX_RECORDED_REQUESTS - changes.length);
  return requests
    .filter((r) => {
      if (!SAFE_METHODS.has(r.method)) return true;
      readsLeft -= 1;
      return readsLeft >= 0;
    })
    .slice(0, MAX_RECORDED_REQUESTS);
}

function withoutQuery(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    parsed.hash = "";
    return parsed.href;
  } catch {
    return url;
  }
}

export interface ResponseWatch {
  /**
   * Waits until every expected request has been answered, and returns why
   * one failed: never sent, no answer, or an error status. The first
   * matching response counts.
   */
  check(timeoutMs: number): Promise<string | undefined>;
  stop(): void;
}

/** Starts listening for the responses a step expects. Call before acting. */
export function watchResponses(
  page: Page,
  expected: ExpectedResponse[],
): ResponseWatch {
  const seen: Array<{ method: string; url: string; status: number }> = [];
  const onResponse = (response: Response) => {
    seen.push({
      method: response.request().method(),
      url: response.url(),
      status: response.status(),
    });
  };
  const onFailed = (request: Request) => {
    seen.push({ method: request.method(), url: request.url(), status: 0 });
  };
  page.on("response", onResponse);
  page.on("requestfailed", onFailed);

  const stop = () => {
    page.off("response", onResponse);
    page.off("requestfailed", onFailed);
  };

  return {
    stop,
    async check(timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      for (const { method, url } of expected) {
        const find = () =>
          seen.find(
            (r) => r.method === method && matchesUrlPattern(url, r.url),
          );
        let match = find();
        while (match === undefined && Date.now() < deadline) {
          await page.waitForTimeout(POLL_MS);
          match = find();
        }

        const request = `${method} ${url}`;
        if (match === undefined) return `${request} was never answered`;
        if (match.status === 0) return `${request} failed without a response`;
        if (match.status >= 400) {
          return `${request} returned ${match.status}`;
        }
      }
      return undefined;
    },
  };
}
