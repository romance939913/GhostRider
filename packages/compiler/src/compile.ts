import {
  COMPILED_FORMAT_VERSION,
  type CompiledAction,
  CompiledJourney,
  type CompiledStep,
  type ElementTarget,
  pageKey,
  type StepErrorCode,
  secretsUsedBy,
  type Trace,
  type TraceStep,
} from "@ghostrider/shared";

export type CompileErrorCode =
  /** Only a recording that reached its goal is evidence that the steps work. */
  | "trace_not_succeeded"
  /** Nothing was checked, so a replay could never fail for the right reason. */
  | "no_assertions";

export type CompileWarningCode =
  /** A dropped step failed in a way that may still have changed the page. */
  | "uncertain_failed_step"
  /** A step picks its element by position, so it can silently hit another one. */
  | "positional_target"
  /** The journey keeps acting after its last assert, so its end isn't checked. */
  | "unverified_ending";

export interface CompileWarning {
  code: CompileWarningCode;
  message: string;
  /** Index of the trace step the warning is about. */
  traceStep: number;
}

export type CompileResult =
  | { ok: true; journey: CompiledJourney; warnings: CompileWarning[] }
  | { ok: false; error: { code: CompileErrorCode; message: string } };

type ReplayableStep = TraceStep & { action: CompiledAction };

/**
 * Compiles a recording into the steps a runner replays without an LLM.
 *
 * Pure: the same trace always gives the same result (no clock, no random
 * IDs), so compiling again after a compiler change shows exactly what moved.
 */
export function compileTrace(trace: Trace): CompileResult {
  if (trace.outcome.status !== "succeeded") {
    return {
      ok: false,
      error: {
        code: "trace_not_succeeded",
        message: `Only a succeeded recording can be compiled, this one is "${trace.outcome.status}": ${trace.outcome.summary}`,
      },
    };
  }

  // Failed steps are the agent finding its way; the ones that worked are the journey.
  const kept = trace.steps.filter(isReplayable);
  if (!kept.some((step) => step.action.type === "assert")) {
    return {
      ok: false,
      error: {
        code: "no_assertions",
        message: "The recording has no passing assert, so it checks nothing.",
      },
    };
  }

  const steps: CompiledStep[] = [
    // The recorder opens the start URL before the agent's first step, so the
    // trace doesn't contain it. As a real step, it can fail and be alerted on.
    {
      index: 0,
      intent: `Open ${trace.startUrl}`,
      action: { type: "navigate", url: trace.startUrl },
      // page.goto already waits for the new page.
      changesUrl: false,
      traceStep: null,
    },
    ...kept.map((step, i) => ({
      index: i + 1,
      intent: step.intent,
      action: step.action,
      changesUrl: changesUrl(trace, step),
      traceStep: step.index,
    })),
  ];

  return {
    ok: true,
    journey: CompiledJourney.parse({
      compiledFormatVersion: COMPILED_FORMAT_VERSION,
      source: {
        traceId: trace.id,
        traceFormatVersion: trace.traceFormatVersion,
      },
      goal: trace.goal,
      requiredSecrets: secretsUsedBy(steps.map((step) => step.action)),
      steps,
    }),
    warnings: findWarnings(trace, kept),
  };
}

function isReplayable(step: TraceStep): step is ReplayableStep {
  return step.result.ok && step.action.type !== "done";
}

/** Did the page have another URL by the time the agent looked again? */
function changesUrl(trace: Trace, step: ReplayableStep): boolean {
  // goto already waits for its page, and an assert can't cause a navigation.
  if (step.action.type === "navigate" || step.action.type === "assert") {
    return false;
  }
  const next = trace.steps[step.index + 1];
  return (
    next !== undefined &&
    pageKey(next.observation.url) !== pageKey(step.observation.url)
  );
}

/**
 * Failures that don't rule out a side effect: a click can time out after the
 * browser has already sent it. The other codes fail before touching the page.
 */
const UNCERTAIN_FAILURES: ReadonlySet<StepErrorCode> = new Set([
  "timeout",
  "navigation_failed",
]);

/** Things a person should look at before activating the journey. */
function findWarnings(trace: Trace, kept: ReplayableStep[]): CompileWarning[] {
  const warnings: CompileWarning[] = [];

  for (const { index, intent, action, result } of trace.steps) {
    // Asserts only look, so a failed one can't have changed anything.
    if (
      !result.ok &&
      action.type !== "assert" &&
      UNCERTAIN_FAILURES.has(result.error.code)
    ) {
      warnings.push({
        code: "uncertain_failed_step",
        message: `"${intent}" was dropped because it failed (${result.error.code}), but it may still have changed the page.`,
        traceStep: index,
      });
    }
  }

  for (const { index, intent, action } of kept) {
    const target = targetOf(action);
    if (target?.nth !== undefined) {
      warnings.push({
        code: "positional_target",
        message: `"${intent}" uses match ${target.nth + 1} of ${target.role} "${target.name}". If the page order changes, it will act on a different element.`,
        traceStep: index,
      });
    }
  }

  const last = kept.at(-1);
  if (last && last.action.type !== "assert") {
    warnings.push({
      code: "unverified_ending",
      message: `Nothing is checked after the last action, "${last.intent}".`,
      traceStep: last.index,
    });
  }

  return warnings.sort((a, b) => a.traceStep - b.traceStep);
}

function targetOf(action: CompiledAction): ElementTarget | undefined {
  switch (action.type) {
    case "navigate":
      return undefined;
    case "click":
    case "select":
    case "type":
      return action.target;
    case "assert":
      return "target" in action.assertion ? action.assertion.target : undefined;
  }
}
