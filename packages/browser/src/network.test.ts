import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { type BrowserSession, launchBrowser } from "./browser.js";
import { recordRequests, watchResponses } from "./network.js";

// A real headless Chromium against a small local site.
let server: Server;
let origin: string;
let session: BrowserSession;
let page: Page;

const PAGE = `<h1>Shop</h1><img src="/logo.png">`;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (path === "/slow") return setTimeout(() => response.end("late"), 4_000);
    if (path === "/broken") response.statusCode = 500;
    if (path.startsWith("/api/")) response.statusCode = 201;
    response.setHeader("content-type", "text/html");
    response.end(path === "/" ? PAGE : "ok");
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  session = await launchBrowser();
}, 30_000);

afterAll(async () => {
  await session?.close();
  server?.close();
});

beforeEach(async () => {
  page = await session.context.newPage();
  await page.goto(`${origin}/`);
});

afterEach(async () => {
  await page.close();
});

const call = (method: string, path: string) =>
  page.evaluate(
    ([method, path]) => {
      // Not awaited: like a click handler, the request outlives the action.
      void fetch(path as string, { method }).catch(() => {});
    },
    [method, path],
  );

describe("recordRequests", () => {
  it("records API calls that start during the action, with their status", async () => {
    await call("GET", "/api/before");
    const { result, requests } = await recordRequests(page, async () => {
      await call("POST", "/api/orders/7?card=4242#x");
      await call("GET", "/broken");
      return "done";
    });

    expect(result).toBe("done");
    expect(requests).toEqual([
      {
        method: "POST",
        url: `${origin}/api/orders/7`,
        resourceType: "fetch",
        status: 201,
      },
      {
        method: "GET",
        url: `${origin}/broken`,
        resourceType: "fetch",
        status: 500,
      },
    ]);
  });

  it("records page loads, but not images", async () => {
    const { requests } = await recordRequests(page, async () => {
      await page.goto(`${origin}/`);
    });
    expect(requests.map((r) => [r.resourceType, r.url])).toEqual([
      ["document", `${origin}/`],
    ]);
  });

  it("records failed requests as status 0", async () => {
    const { requests } = await recordRequests(page, () =>
      call("POST", "http://127.0.0.1:1/api"),
    );
    expect(requests).toMatchObject([{ status: 0 }]);
  });

  it("leaves out requests still waiting for an answer", async () => {
    const { requests } = await recordRequests(page, () => call("GET", "/slow"));
    expect(requests).toEqual([]);
  }, 15_000);

  it("never records a secret in a URL", async () => {
    const { requests } = await recordRequests(
      page,
      () => call("POST", "/api/keys/hunter2-key"),
      { secrets: { key: "hunter2-key" } },
    );
    expect(requests[0]?.url).toBe(`${origin}/api/keys/{{secrets.key}}`);
  });

  it("records the run id as its placeholder", async () => {
    const { requests } = await recordRequests(
      page,
      () => call("POST", "/api/users/ghost-a1b2c3"),
      { runId: "a1b2c3" },
    );
    expect(requests[0]?.url).toBe(`${origin}/api/users/ghost-{{run.id}}`);
  });

  it("keeps every change when there are too many requests", async () => {
    const { requests } = await recordRequests(page, async () => {
      for (let i = 0; i < 60; i++) await call("GET", `/api/read/${i}`);
      await call("POST", "/api/write");
    });
    expect(requests).toHaveLength(50);
    expect(requests.some((r) => r.method === "POST")).toBe(true);
  });
});

describe("watchResponses", () => {
  const expectPost = (path: string) => [
    { method: "POST", url: `${origin}${path}` },
  ];

  it("passes when the request succeeds", async () => {
    const watch = watchResponses(page, expectPost("/api/orders/*"));
    await call("POST", "/api/orders/9");
    expect(await watch.check(2_000)).toBeUndefined();
    watch.stop();
  });

  it("fails on an error status", async () => {
    const watch = watchResponses(page, expectPost("/broken"));
    await call("POST", "/broken");
    expect(await watch.check(2_000)).toBe(`POST ${origin}/broken returned 500`);
    watch.stop();
  });

  it("fails when the request is never sent, or never answered", async () => {
    const watch = watchResponses(page, [
      ...expectPost("/api/orders/*"),
      ...expectPost("/slow"),
    ]);
    await call("GET", "/api/orders/9");
    expect(await watch.check(500)).toBe(
      `POST ${origin}/api/orders/* was never answered`,
    );
    watch.stop();
  });

  it("fails when the request gets no response at all", async () => {
    const watch = watchResponses(page, [
      { method: "POST", url: "http://127.0.0.1:1/api" },
    ]);
    await call("POST", "http://127.0.0.1:1/api");
    expect(await watch.check(2_000)).toBe(
      "POST http://127.0.0.1:1/api failed without a response",
    );
    watch.stop();
  });
});
