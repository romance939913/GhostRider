import { z } from "zod";
import { ExpectedResponse } from "./network.js";
import { secretNamesIn } from "./secrets.js";
import {
  AssertAction,
  ClickAction,
  NavigateAction,
  SelectAction,
  TRACE_FORMAT_VERSION,
  TypeAction,
} from "./trace.js";

/**
 * Compiled journey format v1: what a runner replays, with no LLM involved.
 *
 * Locked by ADR-007. Stored as `journey_versions.steps`, which are never
 * updated, so like the trace format: optional additions are fine, and any
 * breaking change bumps COMPILED_FORMAT_VERSION.
 */
export const COMPILED_FORMAT_VERSION = 1;

/** Everything a trace action can be, except `done`: a replay just ends. */
export const CompiledAction = z.discriminatedUnion("type", [
  NavigateAction,
  ClickAction,
  SelectAction,
  TypeAction,
  AssertAction,
]);
export type CompiledAction = z.infer<typeof CompiledAction>;

export const CompiledStep = z.object({
  /** 0-based position in the compiled journey (not in the trace). */
  index: z.int().min(0),
  /** What the step does, in English. Shown in alerts. */
  intent: z.string().min(1),
  action: CompiledAction,
  /**
   * In the recording, this step led to another URL. A replay waits for that
   * to happen before the next step, so it can't act on the old page.
   */
  changesUrl: z.boolean(),
  /**
   * Requests the step must make, each answered with a success. They made a
   * change on the server in the recording (POST /api/signup → 201), so a
   * replay fails if one goes missing or errors, even when the page looks fine.
   */
  responses: z.array(ExpectedResponse),
  /** Trace step this came from; null for steps the compiler added. */
  traceStep: z.int().min(0).nullable(),
});
export type CompiledStep = z.infer<typeof CompiledStep>;

export const CompiledJourney = z
  .object({
    compiledFormatVersion: z.literal(COMPILED_FORMAT_VERSION),
    source: z.object({
      traceId: z.uuid(),
      traceFormatVersion: z.literal(TRACE_FORMAT_VERSION),
    }),
    goal: z.string().min(1),
    /**
     * Secrets the steps use, sorted. Lets a runner fail before opening a
     * browser when one is missing (GhostRider's fault, not the site's).
     */
    requiredSecrets: z.array(z.string()),
    steps: z.array(CompiledStep).min(1),
  })
  .superRefine((journey, ctx) => {
    journey.steps.forEach((step, i) => {
      if (step.index !== i) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", i, "index"],
          message: `expected index ${i}, got ${step.index}`,
        });
      }
    });

    if (journey.steps[0]?.action.type !== "navigate") {
      ctx.addIssue({
        code: "custom",
        path: ["steps", 0, "action"],
        message: "the first step must navigate to the start URL",
      });
    }

    if (!journey.steps.some((step) => step.action.type === "assert")) {
      ctx.addIssue({
        code: "custom",
        path: ["steps"],
        message: "a journey without an assert would check nothing",
      });
    }

    const used = secretsUsedBy(journey.steps.map((step) => step.action));
    if (used.join() !== journey.requiredSecrets.join()) {
      ctx.addIssue({
        code: "custom",
        path: ["requiredSecrets"],
        message: `expected [${used.join(", ")}], the secrets the steps use`,
      });
    }
  });
export type CompiledJourney = z.infer<typeof CompiledJourney>;

/** Secret names the actions refer to: unique and sorted. */
export function secretsUsedBy(actions: CompiledAction[]): string[] {
  // Placeholders are only ever resolved in typed text.
  const names = actions.flatMap((action) =>
    action.type === "type" ? secretNamesIn(action.text) : [],
  );
  return [...new Set(names)].sort();
}

/** What counts as "the same page": the URL without its query string. */
export function pageKey(url: string): string {
  const parsed = new URL(url);
  parsed.search = "";
  return parsed.href;
}
