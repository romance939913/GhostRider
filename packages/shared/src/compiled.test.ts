import { describe, expect, it } from "vitest";
import { CompiledJourney } from "./compiled.js";

function journey(): CompiledJourney {
  return {
    compiledFormatVersion: 0,
    source: {
      traceId: "3f1c2a9e-8b7d-4c6e-9a1f-2b3c4d5e6f70",
      traceFormatVersion: 1,
    },
    goal: "Log in",
    requiredSecrets: ["password"],
    steps: [
      {
        index: 0,
        intent: "Open https://example.com/",
        action: { type: "navigate", url: "https://example.com/" },
        changesUrl: false,
        responses: [],
        traceStep: null,
      },
      {
        index: 1,
        intent: "Type the password",
        action: {
          type: "type",
          target: { role: "textbox", name: "Password" },
          text: "{{secrets.password}}",
        },
        changesUrl: false,
        responses: [],
        traceStep: 0,
      },
      {
        index: 2,
        intent: "Check the page",
        action: {
          type: "assert",
          assertion: { kind: "textVisible", text: "Welcome" },
        },
        changesUrl: false,
        responses: [],
        traceStep: 1,
      },
    ],
  };
}

/** Paths of all validation issues after applying `mutate` to a valid journey. */
function issuePaths(mutate: (valid: CompiledJourney) => void): string[] {
  const input = journey();
  mutate(input);
  const result = CompiledJourney.safeParse(input);
  return result.success
    ? []
    : result.error.issues.map((issue) => issue.path.join("."));
}

describe("CompiledJourney", () => {
  it("accepts a valid journey", () => {
    expect(issuePaths(() => {})).toEqual([]);
  });

  it("rejects a done action", () => {
    const paths = issuePaths((j) => {
      (j.steps[2] as { action: unknown }).action = {
        type: "done",
        success: true,
        summary: "Done",
      };
    });
    expect(paths).toContain("steps.2.action.type");
  });

  it("rejects a journey that doesn't start by navigating", () => {
    const paths = issuePaths((j) => {
      j.steps.shift();
      j.steps.forEach((step, i) => {
        step.index = i;
      });
    });
    expect(paths).toEqual(["steps.0.action"]);
  });

  it("rejects a journey with no assert", () => {
    expect(issuePaths((j) => j.steps.pop())).toEqual(["steps"]);
  });

  it("rejects steps whose index doesn't match their position", () => {
    const paths = issuePaths((j) => {
      for (const step of j.steps) step.index += 1;
    });
    expect(paths).toContain("steps.0.index");
  });

  it("rejects requiredSecrets that don't match what the steps use", () => {
    const paths = issuePaths((j) => {
      j.requiredSecrets = [];
    });
    expect(paths).toEqual(["requiredSecrets"]);
  });
});
