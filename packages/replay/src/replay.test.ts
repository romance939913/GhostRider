import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type BrowserSession, launchBrowser } from "@ghostrider/browser";
import {
  type CompiledAction,
  CompiledJourney,
  secretsUsedBy,
} from "@ghostrider/shared";
import type { Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { replayJourney } from "./replay.js";

// Drives a real headless Chromium against a small local site.
const PAGES: Record<string, { html: string }> = {
  "/login": {
    html: `<h1>Log in</h1>
      <form action="/home"><label>Password <input type="password"></label>
      <button>Log in</button></form>`,
  },
  "/home": { html: "<h1>Welcome</h1>" },
  "/signup": {
    html: `<label>Email <input id="email"></label>
      <button onclick="document.body.append('Welcome ' + email.value)">Sign up</button>`,
  },
  "/broken": { html: "<h1>Log in</h1><button>Log in</button>" },
  // A wizard where every page has the same button, and saves before moving on.
  "/wizard/1": { html: wizardPage("Step one", "/wizard/2") },
  "/wizard/2": { html: wizardPage("Step two", "/wizard/3") },
  "/wizard/3": { html: "<h1>Finished</h1>" },
  "/slow-list": {
    html: `<p id="status">Loading</p><script>
      setTimeout(() => { document.querySelector("#status").textContent = "Loaded"; }, 1500);
    </script>`,
  },
};

// Replays wait for pages to settle, so they take seconds rather than millis.
vi.setConfig({ testTimeout: 30_000 });

function wizardPage(title: string, next: string): string {
  return `<h1>${title}</h1>
    <button onclick="setTimeout(() => { location.href = '${next}' }, 1500)">Continue</button>`;
}

let server: Server;
let origin: string;
let session: BrowserSession;
let page: Page;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const found = PAGES[path];
    response.writeHead(found ? 200 : 404, { "content-type": "text/html" });
    response.end(found?.html ?? "Not found");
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
});

afterEach(async () => {
  await page.close();
});

type StepSpec = { action: CompiledAction; changesUrl?: boolean };

const click = (name: string): CompiledAction => ({
  type: "click",
  target: { role: "button", name },
});
const seeHeading = (name: string): CompiledAction => ({
  type: "assert",
  assertion: { kind: "elementVisible", target: { role: "heading", name } },
});
const seeText = (text: string): CompiledAction => ({
  type: "assert",
  assertion: { kind: "textVisible", text },
});
const typeEmail = {
  type: "type",
  target: { role: "textbox", name: "Email" },
  text: "",
} as const;
const typePassword: CompiledAction = {
  type: "type",
  target: { role: "textbox", name: "Password" },
  text: "{{secrets.password}}",
};

/** A journey that opens `path`, then does `specs` ("Step 1", "Step 2", ...). */
function journeyOf(path: string, specs: StepSpec[]): CompiledJourney {
  const all: StepSpec[] = [
    { action: { type: "navigate", url: `${origin}${path}` } },
    ...specs,
  ];
  return CompiledJourney.parse({
    compiledFormatVersion: 1,
    source: {
      traceId: "3f1c2a9e-8b7d-4c6e-9a1f-2b3c4d5e6f70",
      traceFormatVersion: 1,
    },
    goal: "Test",
    requiredSecrets: secretsUsedBy(all.map((spec) => spec.action)),
    steps: all.map(({ action, changesUrl }, index) => ({
      index,
      intent: `Step ${index}`,
      action,
      changesUrl: changesUrl ?? false,
      responses: [],
      traceStep: null,
    })),
  });
}

const loginJourney = (path = "/login") =>
  journeyOf(path, [
    { action: typePassword },
    { action: click("Log in"), changesUrl: true },
    { action: seeHeading("Welcome") },
  ]);
const secrets = { password: "hunter2-do-not-leak" };
const FAST = { secrets, stepTimeoutMs: 800 };

const statuses = (result: { steps: Array<{ status: string }> }) =>
  result.steps.map((step) => step.status);

describe("replayJourney", () => {
  it("passes when every step works, and reports each one", async () => {
    const seen: number[] = [];
    const result = await replayJourney(page, loginJourney(), {
      secrets,
      onStep: (step) => seen.push(step.index),
    });

    expect(result.status).toBe("passed");
    expect(statuses(result)).toEqual(["passed", "passed", "passed", "passed"]);
    expect(seen).toEqual([0, 1, 2, 3]);
  });

  it("gives the same result every time", async () => {
    const results: string[] = [];
    for (let run = 0; run < 3; run++) {
      const fresh = await session.context.newPage();
      const { status } = await replayJourney(fresh, loginJourney(), {
        secrets,
      });
      results.push(status);
      await fresh.close();
    }
    expect(results).toEqual(["passed", "passed", "passed"]);
  });

  it("stops at the first failing step and skips the rest", async () => {
    const result = await replayJourney(page, loginJourney("/broken"), FAST);

    expect(result).toMatchObject({
      status: "failed",
      failure: {
        stepIndex: 1,
        intent: "Step 1",
        code: "element_not_found",
      },
    });
    expect(statuses(result)).toEqual([
      "passed",
      "failed",
      "skipped",
      "skipped",
    ]);
  });

  it("fails when an assert doesn't hold", async () => {
    const result = await replayJourney(
      page,
      journeyOf("/home", [{ action: seeHeading("Goodbye") }]),
      FAST,
    );
    expect(result).toMatchObject({
      status: "failed",
      failure: { stepIndex: 1, code: "assertion_failed" },
    });
  });

  it("fails when the site is down", async () => {
    const journey = journeyOf("/home", [{ action: seeHeading("Welcome") }]);
    // Port 1 refuses connections.
    (journey.steps[0] as { action: CompiledAction }).action = {
      type: "navigate",
      url: "http://127.0.0.1:1/",
    };
    expect(await replayJourney(page, journey, FAST)).toMatchObject({
      status: "failed",
      failure: { stepIndex: 0, code: "navigation_failed" },
    });
  });
});

describe("run id", () => {
  const signup = () =>
    journeyOf("/signup", [
      { action: { ...typeEmail, text: "ghost+{{run.id}}@a.test" } },
      { action: click("Sign up") },
      { action: seeText("Welcome ghost+{{run.id}}@a.test") },
    ]);

  it("is new on every run, and the same within one", async () => {
    const first = await replayJourney(page, signup());
    const second = await replayJourney(page, signup());

    expect([first.status, second.status]).toEqual(["passed", "passed"]);
    expect(first.runId).toMatch(/^[0-9a-f]{10}$/);
    expect(second.runId).not.toBe(first.runId);
  });

  it("can be given, e.g. to retry a run with the same values", async () => {
    const result = await replayJourney(page, signup(), { runId: "abc123" });
    expect(result).toMatchObject({ status: "passed", runId: "abc123" });
    expect(await page.textContent("body")).toContain("ghost+abc123@a.test");
  });
});

describe("timing", () => {
  it("waits for content that takes a while to appear", async () => {
    const result = await replayJourney(
      page,
      journeyOf("/slow-list", [{ action: seeText("Loaded") }]),
    );
    expect(result.status).toBe("passed");
  });

  it("doesn't act on the old page while the next one loads", async () => {
    const result = await replayJourney(
      page,
      journeyOf("/wizard/1", [
        { action: click("Continue"), changesUrl: true },
        { action: click("Continue"), changesUrl: true },
        { action: seeHeading("Finished") },
      ]),
    );
    expect(result.status).toBe("passed");
  });

  it("fails when a step stops leading to another page", async () => {
    const result = await replayJourney(
      page,
      journeyOf("/broken", [
        { action: click("Log in"), changesUrl: true },
        // Would pass on the old page: this must not hide the broken button.
        { action: seeHeading("Log in") },
      ]),
      FAST,
    );
    expect(result).toMatchObject({
      status: "failed",
      failure: { stepIndex: 1, code: "timeout" },
    });
  });

  it("fails once the whole journey takes too long", async () => {
    const result = await replayJourney(page, loginJourney(), {
      secrets,
      journeyTimeoutMs: 2_000,
      // Use up the whole budget after the first step.
      onStep: () => {
        const until = Date.now() + 2_000;
        while (Date.now() < until);
      },
    });
    expect(result).toMatchObject({
      status: "failed",
      failure: {
        stepIndex: 1,
        code: "timeout",
        message: "The journey took longer than 2s",
      },
    });
  });
});

describe("GhostRider's own problems", () => {
  it("errors before opening the site when a secret is missing", async () => {
    const result = await replayJourney(page, loginJourney());

    expect(result).toMatchObject({
      status: "errored",
      message: "Missing secret(s): password",
    });
    expect(page.url()).toBe("about:blank");
  });

  it("errors when the page is closed during the run", async () => {
    const result = await replayJourney(page, loginJourney(), {
      secrets,
      onStep: () => void page.close(),
    });
    expect(result.status).toBe("errored");
  });

  it("errors when the page crashes during the run", async () => {
    const result = await replayJourney(
      page,
      journeyOf("/slow-list", [{ action: seeText("Loaded") }]),
      {
        stepTimeoutMs: 3_000,
        onStep: () => void page.goto("chrome://crash").catch(() => {}),
      },
    );
    expect(result.status).toBe("errored");
  });
});

describe("secrets", () => {
  it("never shows a secret in a failure message", async () => {
    const result = await replayJourney(
      page,
      journeyOf("/login", [
        { action: typePassword },
        {
          action: {
            type: "assert",
            assertion: {
              kind: "fieldValue",
              target: { role: "textbox", name: "Password" },
              value: "something else",
            },
          },
        },
      ]),
      FAST,
    );

    expect(result.status).toBe("failed");
    expect(JSON.stringify(result)).toContain("{{secrets.password}}");
    expect(JSON.stringify(result)).not.toContain(secrets.password);
  });
});
