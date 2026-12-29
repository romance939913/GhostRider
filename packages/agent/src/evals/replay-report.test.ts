import { describe, expect, it } from "vitest";
import {
  allPassed,
  type ReplayEvalResult,
  renderReplayReport,
} from "./replay-report.js";

const result = (overrides: Partial<ReplayEvalResult>): ReplayEvalResult => ({
  journeyId: "login",
  runs: 10,
  passed: 10,
  steps: 5,
  responses: 1,
  usesRunId: false,
  warnings: [],
  durationsMs: [1_000, 3_000],
  problems: [],
  ...overrides,
});

const meta = { date: "2026-12-29 18:00", commit: "abc123", tracesDir: "t/" };

describe("allPassed", () => {
  it("needs every run of every journey", () => {
    expect(allPassed([result({}), result({ journeyId: "b" })])).toBe(true);
    expect(allPassed([result({}), result({ passed: 9 })])).toBe(false);
    expect(allPassed([result({ skipped: "no recording" })])).toBe(false);
    expect(allPassed([])).toBe(false);
  });
});

describe("renderReplayReport", () => {
  it("shows each journey's runs, timing and problems", () => {
    const report = renderReplayReport(
      [
        result({}),
        result({
          journeyId: "checkout",
          passed: 9,
          usesRunId: true,
          problems: [{ problem: "step 4: timeout | slow", count: 1 }],
          warnings: [{ code: "positional_target", message: "…", traceStep: 3 }],
        }),
        result({
          journeyId: "todo",
          skipped: "no recording",
          runs: 0,
          passed: 0,
          durationsMs: [],
        }),
      ],
      meta,
    );

    expect(report).toContain("**Not every run passed** · 19/20 runs");
    expect(report).toContain(
      "| login | ✅ 10/10 | 5 | 1 |  | 2.0s | 3.0s |  |",
    );
    expect(report).toContain(
      "| checkout | ❌ 9/10 | 5 | 1 | yes | 2.0s | 3.0s | 1× step 4: timeout \\| slow; warning positional_target |",
    );
    expect(report).toContain("| todo | ⚠️ skipped |");
  });
});
