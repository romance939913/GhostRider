import { z } from "zod";
import { ARIA_ROLE_LIST } from "./aria-roles.js";
import { RecordedRequest } from "./network.js";

/**
 * Trace format v1: the recording agent's step-by-step record of a journey.
 *
 * Locked by ADR-006. It's the contract between the agent (M1), the compiler
 * (M2), storage (M3) and the replay viewer (M4). Additive, optional fields
 * are fine; any breaking change bumps TRACE_FORMAT_VERSION so stored traces
 * stay readable.
 */
export const TRACE_FORMAT_VERSION = 1;

const NonNegativeInt = z.int().min(0);

// ---------------------------------------------------------------------------
// Targets: how the agent points at an element
// ---------------------------------------------------------------------------

/**
 * An element identified by ARIA role + accessible name, exactly what
 * Playwright's `getByRole(role, { name, exact: true })` takes. Using this as
 * the agent's only way to target elements means the trace already contains
 * the stable selector the compiler (M2) needs.
 */
export const ElementTarget = z.object({
  /** ARIA role as shown in the snapshot, e.g. "button", "textbox", "link". */
  role: z.enum(ARIA_ROLE_LIST),
  /** Accessible name, matched exactly, e.g. "Login". */
  name: z.string(),
  /** 0-based index when several elements share the same role + name. */
  nth: NonNegativeInt.optional(),
  /**
   * Picks one of several elements with the same role + name by text next to
   * it: the "Add to cart" near "Sauce Labs Backpack". Set by the compiler in
   * place of nth; the agent never uses it.
   */
  near: z.string().min(1).optional(),
});
export type ElementTarget = z.infer<typeof ElementTarget>;

// ---------------------------------------------------------------------------
// Actions: the agent's tool calls
// ---------------------------------------------------------------------------

export const Assertion = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("textVisible"), text: z.string().min(1) }),
  z.object({ kind: z.literal("elementVisible"), target: ElementTarget }),
  z.object({
    kind: z.literal("fieldValue"),
    /** A text field, or a native <select> (compared by selected option label). */
    target: ElementTarget,
    value: z.string(),
  }),
  z.object({
    kind: z.literal("urlMatches"),
    /** Regular expression source, tested against the full URL. */
    pattern: z
      .string()
      .min(1)
      .refine(isValidRegExp, "pattern must be a valid regular expression"),
  }),
]);
export type Assertion = z.infer<typeof Assertion>;

export const NavigateAction = z.object({
  type: z.literal("navigate"),
  url: z.url(),
});

export const ClickAction = z.object({
  type: z.literal("click"),
  target: ElementTarget,
});

export const SelectAction = z.object({
  type: z.literal("select"),
  /** A native <select> (role "combobox" or "listbox"). */
  target: ElementTarget,
  /** The option's visible label, e.g. "Option 2". */
  option: z.string().min(1),
});

export const TypeAction = z.object({
  type: z.literal("type"),
  target: ElementTarget,
  /** May contain placeholders like {{secrets.password}}; never the secret itself. */
  text: z.string(),
  /** Press Enter after typing. */
  submit: z.boolean().optional(),
});

export const AssertAction = z.object({
  type: z.literal("assert"),
  assertion: Assertion,
});

export const DoneAction = z.object({
  type: z.literal("done"),
  /** The agent's own verdict on whether the goal was achieved. */
  success: z.boolean(),
  summary: z.string(),
});

export const Action = z.discriminatedUnion("type", [
  NavigateAction,
  ClickAction,
  SelectAction,
  TypeAction,
  AssertAction,
  DoneAction,
]);
export type Action = z.infer<typeof Action>;
export type ActionType = Action["type"];

/** The element an action is about, if any. */
export function targetOf(action: Action): ElementTarget | undefined {
  if (action.type === "assert") {
    return "target" in action.assertion ? action.assertion.target : undefined;
  }
  return "target" in action ? action.target : undefined;
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

/** What the agent saw before choosing the step's action. */
export const TraceObservation = z.object({
  url: z.url(),
  title: z.string(),
  /** The snapshot actually sent to the model (after any trimming). */
  snapshot: z.string(),
  /** Length of the untrimmed snapshot, in characters. */
  snapshotChars: NonNegativeInt,
  /** True when the snapshot was trimmed to fit the token budget. */
  truncated: z.boolean(),
});
export type TraceObservation = z.infer<typeof TraceObservation>;

export const StepErrorCode = z.enum([
  "element_not_found",
  "ambiguous_target",
  "timeout",
  "navigation_failed",
  "assertion_failed",
  "invalid_action",
]);
export type StepErrorCode = z.infer<typeof StepErrorCode>;

export const StepResult = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    durationMs: NonNegativeInt,
    /** Page URL after the action, to spot navigations. */
    urlAfter: z.url(),
  }),
  z.object({
    ok: z.literal(false),
    durationMs: NonNegativeInt,
    error: z.object({ code: StepErrorCode, message: z.string() }),
  }),
]);
export type StepResult = z.infer<typeof StepResult>;

export const TokenUsage = z.object({
  /** All input tokens, including any read from or written to the cache. */
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  /** Part of inputTokens served from the prompt cache (billed much lower). */
  cacheReadTokens: NonNegativeInt.optional(),
  /** Part of inputTokens written to the prompt cache (billed a bit higher). */
  cacheWriteTokens: NonNegativeInt.optional(),
});
export type TokenUsage = z.infer<typeof TokenUsage>;

export const TraceStep = z.object({
  /** 0-based position in the trace. */
  index: NonNegativeInt,
  observation: TraceObservation,
  /** The model's free-form reasoning. For debugging; never shown in alerts. */
  thought: z.string(),
  /**
   * One short English line describing what the step does, e.g.
   * "Click the Login button". Stored on every compiled step and used in
   * alerts ("couldn't click the Login button").
   */
  intent: z.string().min(1),
  action: Action,
  /**
   * Set when the target used nth, and text from the goal identifies the same
   * element: what the compiler can use as the target's `near` instead.
   */
  near: z.string().min(1).optional(),
  result: StepResult,
  /**
   * Page loads and API calls that started during the step, until the page
   * settled. Recorded for actions only (not asserts), at most 50.
   */
  requests: z.array(RecordedRequest).optional(),
  usage: TokenUsage,
});
export type TraceStep = z.infer<typeof TraceStep>;

// ---------------------------------------------------------------------------
// Trace
// ---------------------------------------------------------------------------

export const TraceOutcomeStatus = z.enum([
  /** Agent called done(success: true). */
  "succeeded",
  /**
   * The journey can't be completed on the site: the agent called
   * done(success: false), or the start URL didn't load.
   */
  "failed",
  /** Hit the maximum number of steps. */
  "step_limit",
  /** Hit the token / cost budget. */
  "budget_exceeded",
  /** GhostRider's own fault: browser crash, LLM API error, etc. */
  "error",
]);
export type TraceOutcomeStatus = z.infer<typeof TraceOutcomeStatus>;

export const Trace = z
  .object({
    traceFormatVersion: z.literal(TRACE_FORMAT_VERSION),
    id: z.uuid(),
    goal: z.string().min(1),
    startUrl: z.url(),
    /** The value {{run.id}} had in this recording. */
    runId: z.string().min(1).optional(),
    model: z.object({ provider: z.string().min(1), name: z.string().min(1) }),
    startedAt: z.iso.datetime(),
    finishedAt: z.iso.datetime(),
    outcome: z.object({ status: TraceOutcomeStatus, summary: z.string() }),
    steps: z.array(TraceStep),
    totals: TokenUsage.extend({ costUsd: z.number().nonnegative().optional() }),
  })
  .superRefine((trace, ctx) => {
    trace.steps.forEach((step, i) => {
      if (step.index !== i) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", i, "index"],
          message: `expected index ${i}, got ${step.index}`,
        });
      }
    });

    // "succeeded" must be backed by the agent's own done(success: true).
    const last = trace.steps.at(-1);
    const endsWithSuccessfulDone =
      last?.action.type === "done" && last.action.success;
    if (trace.outcome.status === "succeeded" && !endsWithSuccessfulDone) {
      ctx.addIssue({
        code: "custom",
        path: ["outcome", "status"],
        message:
          'a "succeeded" trace must end with a done action where success is true',
      });
    }
  });
export type Trace = z.infer<typeof Trace>;

function isValidRegExp(source: string): boolean {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}
