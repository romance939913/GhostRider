import { readFileSync } from "node:fs";
import {
  type Action,
  type RecordedRequest,
  type StepErrorCode,
  Trace,
  type TraceStep,
} from "@ghostrider/shared";
import { describe, expect, it } from "vitest";
import { compileTrace } from "./compile.js";

/** saucedemo login: type, type (secret), click, assert, done. */
const fixture = Trace.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../../shared/src/fixtures/saucedemo-login.trace.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);

type StepSpec = {
  action: Action;
  intent?: string;
  failed?: StepErrorCode;
  near?: string;
  requests?: RecordedRequest[];
  /** Where the page was before the step. */
  url?: string;
};

const click = (name: string, nth?: number): Action => ({
  type: "click",
  target: { role: "button", name, nth },
});
const assertText = (text: string): Action => ({
  type: "assert",
  assertion: { kind: "textVisible", text },
});
const done: Action = { type: "done", success: true, summary: "Done" };

/** A valid trace with these steps, built on the fixture. */
function traceOf(specs: StepSpec[]): Trace {
  const base = fixture.steps[0] as TraceStep;
  return Trace.parse({
    ...fixture,
    steps: specs.map(
      ({ action, intent, failed, near, requests, url }, index) => ({
        ...base,
        index,
        observation: { ...base.observation, url: url ?? base.observation.url },
        intent: intent ?? `Step ${index}`,
        action,
        near,
        requests,
        result: failed
          ? { ok: false, durationMs: 1, error: { code: failed, message: "no" } }
          : { ok: true, durationMs: 1, urlAfter: fixture.startUrl },
      }),
    ),
  });
}

function compiled(trace: Trace) {
  const result = compileTrace(trace);
  if (!result.ok) throw new Error(`didn't compile: ${result.error.message}`);
  return result;
}

const warningCodes = (trace: Trace) =>
  compiled(trace).warnings.map((warning) => warning.code);

describe("compileTrace", () => {
  it("compiles the saucedemo login recording", () => {
    const { journey, warnings } = compiled(fixture);

    expect(
      journey.steps.map((s) => [s.index, s.traceStep, s.action.type, s.intent]),
    ).toEqual([
      [0, null, "navigate", "Open https://www.saucedemo.com/"],
      [1, 0, "type", "Type the username standard_user"],
      [2, 1, "type", "Type the password"],
      [3, 2, "click", "Click the Login button"],
      [4, 3, "assert", "Check that the Products page is shown"],
    ]);
    expect(journey.source.traceId).toBe(fixture.id);
    expect(warnings).toEqual([]);
  });

  it("keeps secrets as placeholders and lists the ones it needs", () => {
    const { journey } = compiled(fixture);
    expect(journey.requiredSecrets).toEqual(["password"]);
    expect(JSON.stringify(journey)).toContain("{{secrets.password}}");
  });

  it("marks the step that led to another URL", () => {
    const { journey } = compiled(fixture);
    expect(
      journey.steps.filter((s) => s.changesUrl).map((s) => s.intent),
    ).toEqual(["Click the Login button"]);
  });

  it("only marks actions, and ignores the query string", () => {
    const { journey } = compiled(
      traceOf([
        { action: click("Filter"), url: "https://a.test/list" },
        { action: assertText("Results"), url: "https://a.test/list?q=1" },
        { action: done, url: "https://a.test/other" },
      ]),
    );
    expect(journey.steps.map((s) => s.changesUrl)).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("is deterministic and doesn't modify the trace", () => {
    const before = structuredClone(fixture);
    expect(compileTrace(fixture)).toEqual(compileTrace(fixture));
    expect(fixture).toEqual(before);
  });

  it("drops failed steps and renumbers the rest", () => {
    const { journey } = compiled(
      traceOf([
        { action: click("Log in"), failed: "element_not_found" },
        { action: click("Sign in") },
        { action: assertText("Welcome") },
        { action: done },
      ]),
    );
    expect(journey.steps.map((s) => [s.index, s.traceStep])).toEqual([
      [0, null],
      [1, 1],
      [2, 2],
    ]);
  });

  it.each(["failed", "step_limit", "budget_exceeded", "error"] as const)(
    "refuses a recording that ended as %s",
    (status) => {
      const result = compileTrace({
        ...fixture,
        outcome: { status, summary: "Stopped" },
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "trace_not_succeeded" },
      });
    },
  );

  it("refuses a recording whose only assert failed", () => {
    const result = compileTrace(
      traceOf([
        { action: click("Sign in") },
        { action: assertText("Welcome"), failed: "assertion_failed" },
        { action: done },
      ]),
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "no_assertions" },
    });
  });
});

describe("targets", () => {
  it("replaces a position with the text that identifies the element", () => {
    const target = { role: "button", name: "Add to cart", nth: 0 } as const;
    const { journey, warnings } = compiled(
      traceOf([
        { action: click("Add to cart", 0), near: "Backpack" },
        {
          action: {
            type: "assert",
            assertion: { kind: "elementVisible", target },
          },
          near: "Bike Light",
        },
        { action: done },
      ]),
    );
    expect(journey.steps.slice(1).map((s) => s.action)).toEqual([
      {
        type: "click",
        target: { role: "button", name: "Add to cart", near: "Backpack" },
      },
      {
        type: "assert",
        assertion: {
          kind: "elementVisible",
          target: { role: "button", name: "Add to cart", near: "Bike Light" },
        },
      },
    ]);
    expect(warnings).toEqual([]);
  });
});

describe("network asserts", () => {
  const site = "https://www.saucedemo.com";
  const request = (
    method: string,
    url: string,
    status = 201,
    resourceType: RecordedRequest["resourceType"] = "fetch",
  ): RecordedRequest => ({ method, url, status, resourceType });

  /** The responses each compiled step expects. */
  const expected = (requests: RecordedRequest[]) =>
    compiled(
      traceOf([
        { action: click("Save"), requests },
        { action: assertText("Saved") },
        { action: done },
      ]),
    ).journey.steps.map((step) => step.responses);

  it("expects the changes the step made to succeed again", () => {
    expect(
      expected([
        request("POST", `${site}/api/orders/8213`),
        request("POST", `${site}/login`, 303, "document"),
        request("DELETE", "https://api.saucedemo.com/cart"),
      ]),
    ).toEqual([
      [],
      [
        { method: "POST", url: `${site}/api/orders/*` },
        { method: "POST", url: `${site}/login` },
        { method: "DELETE", url: "https://api.saucedemo.com/cart" },
      ],
      [],
    ]);
  });

  it("leaves out reads, failures, other sites and secrets", () => {
    expect(
      expected([
        request("GET", `${site}/api/cart`, 200),
        request("POST", `${site}/api/log`, 500),
        request("POST", `${site}/api/log`, 0),
        request("POST", "https://analytics.example/collect"),
        request("PUT", `${site}/api/keys/{{secrets.key}}`),
      ]),
    ).toEqual([[], [], []]);
  });

  it("expects a repeated request once", () => {
    expect(
      expected([
        request("POST", `${site}/api/items/1`),
        request("POST", `${site}/api/items/2`),
      ])[1],
    ).toEqual([{ method: "POST", url: `${site}/api/items/*` }]);
  });
});

describe("covered asserts", () => {
  /** The texts still asserted after compiling. */
  const asserted = (actions: Action[]) =>
    compiled(
      traceOf([...actions, done].map((action) => ({ action }))),
    ).journey.steps.flatMap(({ action }) =>
      action.type === "assert" && action.assertion.kind === "textVisible"
        ? [action.assertion.text]
        : [],
    );

  it("drops the weaker of two asserts in a row, in either order", () => {
    const weak = assertText("item left");
    const strong = assertText("1 item left");
    expect(asserted([weak, strong])).toEqual(["1 item left"]);
    expect(asserted([strong, weak])).toEqual(["1 item left"]);
  });

  it("keeps one of several identical asserts", () => {
    const same = assertText("Saved");
    expect(asserted([same, same, same])).toEqual(["Saved"]);
  });

  it("keeps asserts with an action in between: the page may have changed", () => {
    expect(
      asserted([
        assertText("item left"),
        click("Next"),
        assertText("1 item left"),
      ]),
    ).toEqual(["item left", "1 item left"]);
  });

  it("keeps asserts that check different things", () => {
    expect(asserted([assertText("Order placed"), assertText("$29")])).toEqual([
      "Order placed",
      "$29",
    ]);
  });
});

describe("compileTrace warnings", () => {
  it("warns about a dropped step that may have had an effect", () => {
    const trace = traceOf([
      { action: click("Pay"), intent: "Click Pay", failed: "timeout" },
      { action: assertText("Thanks") },
      { action: done },
    ]);
    expect(compiled(trace).warnings).toEqual([
      {
        code: "uncertain_failed_step",
        message: expect.stringContaining('"Click Pay"'),
        traceStep: 0,
      },
    ]);
  });

  it("doesn't warn about failures that never touched the page", () => {
    expect(
      warningCodes(
        traceOf([
          { action: click("Pay"), failed: "ambiguous_target" },
          { action: assertText("Thanks"), failed: "timeout" },
          { action: assertText("Thank you") },
          { action: done },
        ]),
      ),
    ).toEqual([]);
  });

  it("warns about targets picked by position, including nth 0", () => {
    expect(
      warningCodes(
        traceOf([
          { action: click("Add to cart", 0) },
          { action: assertText("1 item") },
          { action: done },
        ]),
      ),
    ).toEqual(["positional_target"]);
  });

  it("warns when the last action isn't checked", () => {
    expect(
      warningCodes(
        traceOf([
          { action: assertText("Cart") },
          { action: click("Place order") },
          { action: done },
        ]),
      ),
    ).toEqual(["unverified_ending"]);
  });
});
