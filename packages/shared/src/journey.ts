import { z } from "zod";
import { TraceOutcomeStatus } from "./trace.js";

/**
 * The states journeys, recordings and runs move through. The database builds
 * its CHECK constraints from these, so code and tables can't disagree.
 */

export const SiteVerificationMethod = z.enum(["dns_txt", "meta_tag"]);
export type SiteVerificationMethod = z.infer<typeof SiteVerificationMethod>;

export const JourneyStatus = z.enum([
  /** Created, never recorded. */
  "draft",
  /** The agent is recording it. */
  "recording",
  /** Has a version to run, by hand only. */
  "ready",
  /** Runs on its schedule. */
  "active",
  /** Has a schedule, but it's switched off. */
  "paused",
  /** Hidden; keeps its history. */
  "archived",
]);
export type JourneyStatus = z.infer<typeof JourneyStatus>;

/** Alerts fire only when this changes, so an outage alerts once. */
export const JourneyHealth = z.enum(["unknown", "passing", "failing"]);
export type JourneyHealth = z.infer<typeof JourneyHealth>;

/** How often a journey can run, in minutes. */
export const IntervalMinutes = z.literal([5, 15, 60]);
export type IntervalMinutes = z.infer<typeof IntervalMinutes>;

/** Waiting, running, then however the trace ended. */
export const RecordingStatus = z.enum([
  "queued",
  "running",
  ...TraceOutcomeStatus.options,
]);
export type RecordingStatus = z.infer<typeof RecordingStatus>;

export const RunTrigger = z.enum(["schedule", "manual"]);
export type RunTrigger = z.infer<typeof RunTrigger>;

export const RunStatus = z.enum([
  "queued",
  "running",
  "passed",
  /** The site's fault: worth an alert. */
  "failed",
  /** GhostRider's fault: never alerted as a site failure. */
  "errored",
]);
export type RunStatus = z.infer<typeof RunStatus>;

export const RunStepStatus = z.enum(["passed", "failed", "skipped"]);
export type RunStepStatus = z.infer<typeof RunStepStatus>;

/** A journey that fails is tried once more before anyone is alerted. */
export const MAX_JOURNEY_ATTEMPTS = 2;
