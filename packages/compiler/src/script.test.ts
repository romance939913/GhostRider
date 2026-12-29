import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { type BrowserSession, launchBrowser } from "@ghostrider/browser";
import { replayJourney } from "@ghostrider/replay";
import {
  type CompiledAction,
  CompiledJourney,
  type ElementTarget,
  secretsUsedBy,
} from "@ghostrider/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateScript } from "./script.js";

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));

type StepSpec = {
  action: CompiledAction;
  changesUrl?: boolean;
  /** Expected requests on the start URL's site, e.g. "POST /api/orders/*". */
  responses?: string[];
  intent?: string;
};

function journeyOf(
  startUrl: string,
  specs: StepSpec[],
  goal = "Test",
): CompiledJourney {
  const all: StepSpec[] = [
    { action: { type: "navigate", url: startUrl } },
    ...specs,
  ];
  return CompiledJourney.parse({
    compiledFormatVersion: 0,
    source: {
      traceId: "3f1c2a9e-8b7d-4c6e-9a1f-2b3c4d5e6f70",
      traceFormatVersion: 1,
    },
    goal,
    requiredSecrets: secretsUsedBy(all.map((spec) => spec.action)),
    steps: all.map(({ action, changesUrl, responses = [], intent }, index) => ({
      index,
      intent: intent ?? `Step ${index}`,
      action,
      changesUrl: changesUrl ?? false,
      responses: responses.map((request) => {
        const [method, path] = request.split(" ");
        return { method, url: `${new URL(startUrl).origin}${path}` };
      }),
      traceStep: null,
    })),
  });
}

const click = (
  name: string,
  which: Pick<ElementTarget, "nth" | "near"> = {},
): CompiledAction => ({
  type: "click",
  target: { role: "button", name, ...which },
});
const type = (
  name: string,
  text: string,
  submit?: boolean,
): CompiledAction => ({
  type: "type",
  target: { role: "textbox", name },
  text,
  submit,
});
const seeText = (text: string): CompiledAction => ({
  type: "assert",
  assertion: { kind: "textVisible", text },
});
const seeButton = (
  name: string,
  which: Pick<ElementTarget, "nth" | "near"> = {},
): CompiledAction => ({
  type: "assert",
  assertion: {
    kind: "elementVisible",
    target: { role: "button", name, ...which },
  },
});
const seeValue = (
  role: "textbox" | "combobox",
  name: string,
  value: string,
): CompiledAction => ({
  type: "assert",
  assertion: { kind: "fieldValue", target: { role, name }, value },
});
const seeUrl = (pattern: string): CompiledAction => ({
  type: "assert",
  assertion: { kind: "urlMatches", pattern },
});
const pickSize = (option: string): CompiledAction => ({
  type: "select",
  target: { role: "combobox", name: "Size" },
  option,
});

describe("generateScript", () => {
  it("writes a readable Playwright test", async () => {
    const journey = CompiledJourney.parse(
      JSON.parse(
        readFileSync(
          new URL(
            "../examples/saucedemo-checkout.compiled.json",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    );
    // After changing the generator: vitest -u, and review the diff.
    await expect(generateScript(journey)).toMatchFileSnapshot(
      "../examples/saucedemo-checkout.ts",
    );
  });

  it("only includes the helpers it uses", () => {
    const script = generateScript(
      journeyOf("https://a.test/", [{ action: seeText("Hi") }]),
    );
    expect(script.match(/(?<=function )\w+/g)).toEqual(["expectVisible"]);
    expect(script).not.toContain("Page");
  });

  it("never contains a secret, only where to get it", () => {
    const script = generateScript(
      journeyOf("https://a.test/", [
        { action: type("Key", "id-{{secrets.api_key}}!") },
        { action: seeText("Hi") },
      ]),
    );
    expect(script).toContain('.fill("id-" + secret("api_key") + "!")');
    expect(script).toContain("SECRET_API_KEY");
  });

  it("makes a new run id in each run, only if the journey uses one", () => {
    const fresh = generateScript(
      journeyOf("https://a.test/", [
        { action: type("Email", "{{run.id}}@{{secrets.domain}}") },
        { action: seeText("Hi {{run.id}}!") },
      ]),
    );
    expect(fresh).toContain("  const runId = crypto.randomUUID()");
    expect(fresh).toContain('.fill(runId + "@" + secret("domain"))');
    expect(fresh).toContain('page.getByText("Hi " + runId + "!")');

    const fixed = generateScript(
      journeyOf("https://a.test/", [{ action: seeText("Hi") }]),
    );
    expect(fixed).not.toContain("runId");
  });

  it("keeps a step's intent inside its comment", () => {
    const lineBreaks = ["\n", "\r", "\u2028", "\u2029"];
    const script = generateScript(
      journeyOf("https://a.test/", [
        {
          intent: lineBreaks.map((end) => `Look${end}evil();`).join(""),
          action: seeText("Hi"),
        },
      ]),
    );
    expect(script).toContain(
      "  // Look evil();Look evil();Look evil();Look evil();\n",
    );
  });
});

// ---------------------------------------------------------------------------
// The script is only worth reading if it does what the replay does. So run
// both, for real, on sites that work and sites that are broken.
// ---------------------------------------------------------------------------

const PAGE = `
  <h1>Shop</h1>
  <label>Email <input></label>
  <label>Size <select><option value="s">Small</option><option value="l">Large</option></select></label>
  <form onsubmit="event.preventDefault(); document.querySelector('#found').textContent = 'Found ' + this.q.value + (/^[0-9a-f]{10}$/.test(this.q.value) ? ' (an id)' : '')">
    <label>Search <input name="q"></label>
  </form>
  <p id="found"></p>
  <button onclick="location.href = '/next'">&#xf090; Sign in</button>
  <button>Broken</button>
  <button onclick="fetch('/api/orders/' + Date.now(), { method: 'POST' })">Order</button>
  <button onclick="fetch('/api/fail', { method: 'POST' })">Order badly</button>
  <form method="post" action="/login"><button>Submit login</button></form>
  <p id="late"></p>
  <script>setTimeout(() => { document.querySelector("#late").textContent = "All loaded"; }, 700)</script>
  <main>${["Backpack", "Bike Light", "Backpack Cover"]
    .map(
      (name) =>
        `<div><b>${name}</b><div><button onclick="document.querySelector('#found').textContent = 'Added ${name}'">Add</button></div></div>`,
    )
    .join("")}</main>`;

// biome-ignore lint/suspicious/noTemplateCurlyInString: it must not be one
const TRICKY = "\"'`${1}</p>\\";

type Case = {
  name: string;
  specs: StepSpec[];
  failsAt?: number;
  goal?: string;
};

const CASES: Case[] = [
  {
    name: "a working journey",
    specs: [
      { action: type("Email", "me+{{secrets.tag}}@a.test") },
      { action: seeValue("textbox", "Email", "me+x1@a.test") },
      { action: pickSize("Large") },
      { action: seeValue("combobox", "Size", "Large") },
      { action: type("Search", "bags", true) },
      { action: seeText("found BAGS") },
      { action: seeText("All loaded") },
      { action: click("Add", { near: "Bike Light" }) },
      { action: seeText("Added Bike Light") },
      { action: click("Add", { nth: 2 }) },
      { action: seeText("Added Backpack Cover") },
      { action: seeButton("Add") },
      { action: seeButton("Add", { near: "Bike Light" }) },
      { action: seeUrl("/shop$") },
      { action: click("Order"), responses: ["POST /api/orders/*"] },
      { action: click("Sign in"), changesUrl: true },
      { action: seeText("Signed in") },
      { action: seeUrl("^http://.*/next$") },
    ],
  },
  {
    name: "values made fresh for each run",
    specs: [
      { action: type("Email", "ghost+{{run.id}}@a.test") },
      { action: seeValue("textbox", "Email", "ghost+{{run.id}}@a.test") },
      { action: type("Search", "{{run.id}}", true) },
      { action: seeText("Found {{run.id}} (an id)") },
      { action: seeUrl("/shop") },
    ],
  },
  {
    name: "a run id that isn't what was typed",
    specs: [
      { action: type("Email", "ghost+fixed@a.test") },
      { action: seeValue("textbox", "Email", "ghost+{{run.id}}@a.test") },
    ],
    failsAt: 2,
  },
  {
    name: "text full of quotes and code",
    goal: `Type ${TRICKY}\nand look`,
    specs: [
      {
        intent: `Type ${TRICKY}\nthrow new Error("ran as code")`,
        action: type("Email", TRICKY),
      },
      { action: seeValue("textbox", "Email", TRICKY) },
    ],
  },
  {
    name: "a missing element",
    specs: [{ action: click("Log in") }, { action: seeText("Shop") }],
    failsAt: 1,
  },
  {
    name: "a name that's only part of the element's",
    specs: [{ action: click("Sign") }, { action: seeText("Shop") }],
    failsAt: 1,
  },
  {
    name: "several elements with the same name",
    specs: [{ action: click("Add") }, { action: seeText("Shop") }],
    failsAt: 1,
  },
  {
    name: "an nth that doesn't exist",
    specs: [
      { action: seeText("Shop") },
      { action: seeButton("Add", { nth: 3 }) },
    ],
    failsAt: 2,
  },
  {
    name: "nearby text that isn't there",
    specs: [
      { action: click("Add", { near: "Tent" }) },
      { action: seeText("Shop") },
    ],
    failsAt: 1,
  },
  {
    name: "nearby text next to several matches",
    specs: [
      { action: seeText("Shop") },
      { action: seeButton("Add", { near: "Backpack" }) },
    ],
    failsAt: 2,
  },
  {
    name: "nearby text for the only match",
    specs: [
      { action: click("Broken", { near: "Shop" }) },
      { action: seeText("Shop") },
    ],
    failsAt: 1,
  },
  {
    name: "a form post that redirects",
    specs: [
      {
        action: click("Submit login"),
        changesUrl: true,
        responses: ["POST /login"],
      },
      { action: seeText("Signed in") },
    ],
  },
  {
    name: "an API call that fails",
    specs: [
      { action: click("Order badly"), responses: ["POST /api/fail"] },
      { action: seeText("Shop") },
    ],
    failsAt: 1,
  },
  {
    name: "an API call that's never made",
    specs: [
      { action: click("Broken"), responses: ["POST /api/orders/*"] },
      { action: seeText("Shop") },
    ],
    failsAt: 1,
  },
  {
    name: "an API call to another endpoint",
    specs: [
      { action: click("Order"), responses: ["POST /api/refunds/*"] },
      { action: seeText("Shop") },
    ],
    failsAt: 1,
  },
  {
    name: "a form post that sends something else",
    specs: [
      {
        action: click("Submit login"),
        changesUrl: true,
        responses: ["POST /api/fail"],
      },
      { action: seeText("Signed in") },
    ],
    failsAt: 1,
  },
  {
    name: "a button that no longer leads anywhere",
    specs: [
      { action: click("Broken"), changesUrl: true },
      { action: seeText("Shop") },
    ],
    failsAt: 1,
  },
  {
    name: "a missing dropdown option",
    specs: [{ action: pickSize("Huge") }, { action: seeText("Shop") }],
    failsAt: 1,
  },
  {
    name: "another option selected",
    specs: [{ action: seeValue("combobox", "Size", "Large") }],
    failsAt: 1,
  },
  {
    name: "another field value",
    specs: [{ action: seeValue("textbox", "Email", "me@a.test") }],
    failsAt: 1,
  },
  {
    name: "missing text",
    specs: [{ action: seeText("Sale") }],
    failsAt: 1,
  },
  {
    name: "another URL",
    specs: [{ action: seeUrl("/checkout$") }],
    failsAt: 1,
  },
];

/** "passed", or the index of the step that failed. */
type Verdict = "passed" | number | string;

const secrets = { tag: "x1" };
const FAST_TIMEOUT_MS = 2_000;

describe("the script and the replay agree on", () => {
  let server: Server;
  let origin: string;
  let dir: string;
  let session: BrowserSession;
  const scripts: string[] = [];
  let verdicts: Verdict[];

  const journeyFor = ({ specs, goal }: Case) =>
    journeyOf(`${origin}/shop`, specs, goal);

  beforeAll(async () => {
    server = createServer((request, response) => {
      const { url = "/", method } = request;
      if (method === "POST" && url === "/login") {
        response.writeHead(303, { location: "/next" }).end();
      } else if (url.startsWith("/api/")) {
        response.writeHead(url === "/api/fail" ? 500 : 201).end("{}");
      } else {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(url === "/next" ? "<h1>Signed in</h1>" : PAGE);
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve()),
    );
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // Inside the package, so that scripts can import @playwright/test.
    dir = await mkdtemp(`${PACKAGE_DIR}.script-tests-`);
    for (const [i, testCase] of CASES.entries()) {
      const script = generateScript(journeyFor(testCase));
      // Waiting the full time for every failure would take minutes.
      const faster = script.replace(
        "const timeout = 15_000;",
        `const timeout = ${FAST_TIMEOUT_MS};`,
      );
      if (faster === script) throw new Error("the script's timeout has moved");
      scripts.push(faster);
      await writeFile(`${dir}/${i}.spec.ts`, faster);
    }

    session = await launchBrowser();
    verdicts = await runScripts(dir, scripts);
  }, 120_000);

  afterAll(async () => {
    await session?.close();
    server?.close();
    if (dir) await rm(dir, { recursive: true });
  });

  it.each(CASES.map((testCase, i) => ({ ...testCase, i })))(
    "$name",
    async (testCase) => {
      const page = await session.context.newPage();
      const result = await replayJourney(page, journeyFor(testCase), {
        secrets,
        stepTimeoutMs: FAST_TIMEOUT_MS,
      });
      await page.close();

      const expected = testCase.failsAt ?? "passed";
      expect({
        replay:
          result.status === "failed" ? result.failure.stepIndex : result.status,
        script: verdicts[testCase.i],
      }).toEqual({ replay: expected, script: expected });
    },
    30_000,
  );

  it("type-checks", async () => {
    await writeFile(
      `${dir}/tsconfig.json`,
      JSON.stringify({
        extends: "../../../tsconfig.base.json",
        compilerOptions: {
          noEmit: true,
          noUnusedLocals: true,
          types: ["node"],
        },
        include: ["*.spec.ts"],
      }),
    );
    const result = await runNode("typescript/package.json", "bin/tsc", [
      "-p",
      dir,
    ]);
    expect(result).toEqual({ ok: true, output: "" });
  }, 60_000);
});

/** Runs all scripts with Playwright's own test runner. */
async function runScripts(dir: string, scripts: string[]): Promise<Verdict[]> {
  await writeFile(
    `${dir}/playwright.config.ts`,
    `export default { testDir: ".", outputDir: "results", reporter: "json", fullyParallel: true, workers: 2 };`,
  );
  const { output } = await runNode(
    "@playwright/test/package.json",
    "cli.js",
    ["test", "--config", `${dir}/playwright.config.ts`],
    Object.fromEntries(
      Object.entries(secrets).map(([name, value]) => [
        `SECRET_${name.toUpperCase()}`,
        value,
      ]),
    ),
  );

  type Report = {
    suites: Array<{
      file: string;
      specs: Array<{
        ok: boolean;
        tests: Array<{
          results: Array<{ error?: { message?: string; stack?: string } }>;
        }>;
      }>;
    }>;
  };
  const report = JSON.parse(output) as Report;

  return scripts.map((script, i) => {
    const spec = report.suites.find((suite) => suite.file === `${i}.spec.ts`)
      ?.specs[0];
    if (!spec) return "didn't run";
    if (spec.ok) return "passed";
    const error = spec.tests[0]?.results[0]?.error;
    return failedStep(script, `${i}.spec.ts`, error?.stack ?? "");
  });
}

/** The step a script was at when it failed, from the error's stack. */
function failedStep(script: string, file: string, stack: string): Verdict {
  const lines = script.split("\n");
  const start = lines.findIndex((line) => line.startsWith("test("));
  const end = lines.indexOf("});", start);

  // The innermost frame inside the test, rather than in a helper.
  const at = [...stack.matchAll(/([^\s(/]+\.spec\.ts):(\d+):\d+/g)]
    .filter((match) => match[1] === file)
    .map((match) => Number(match[2]) - 1)
    .find((line) => line > start && line < end);
  if (at === undefined) return `failed outside the steps: ${stack}`;

  return (
    lines.slice(start, at + 1).filter((line) => line.startsWith("  // "))
      .length - 1
  );
}

/** Runs a package's command, and returns what it printed, even if it fails. */
function runNode(
  manifest: string,
  bin: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<{ ok: boolean; output: string }> {
  const require = createRequire(import.meta.url);
  const path = require.resolve(manifest).replace(/package\.json$/, bin);
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [path, ...args],
      {
        cwd: PACKAGE_DIR,
        maxBuffer: 10_000_000,
        env: { ...process.env, ...env },
      },
      (error, stdout, stderr) =>
        resolve({ ok: error === null, output: stdout || stderr }),
    );
  });
}
