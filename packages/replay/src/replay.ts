import {
  execute,
  stableSnapshot,
  waitForSettled,
  watchResponses,
} from "@ghostrider/browser";
import {
  type CompiledJourney,
  type CompiledStep,
  JOURNEY_TIMEOUT_MS,
  newRunId,
  pageKey,
  redactValues,
  STEP_TIMEOUT_MS,
  type StepErrorCode,
  type StepResult,
} from "@ghostrider/shared";
import { errors, type Page } from "playwright";

export interface ReplayOptions {
  /** Values for `{{secrets.<name>}}` placeholders. */
  secrets?: Record<string, string>;
  /** The value of {{run.id}}. Defaults to a new one, as every run needs. */
  runId?: string;
  stepTimeoutMs?: number;
  /** No step starts after this long. */
  journeyTimeoutMs?: number;
  /** Called after every step that ran, e.g. to print progress. */
  onStep?: (step: CompiledStep, result: StepResult) => void;
}

export interface ReplayedStep {
  index: number;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
}

export interface ReplayFailure {
  stepIndex: number;
  intent: string;
  code: StepErrorCode;
  message: string;
}

/**
 * - passed: every step worked.
 * - failed: the site didn't do what it did in the recording. Worth an alert.
 * - errored: GhostRider's own problem (missing secret, crashed browser).
 *   Never alerted as a site failure.
 */
export type ReplayResult = {
  durationMs: number;
  steps: ReplayedStep[];
  /** What {{run.id}} was, e.g. to find the account this run signed up. */
  runId: string;
} & (
  | { status: "passed" }
  | { status: "failed"; failure: ReplayFailure }
  | { status: "errored"; message: string }
);

/**
 * Replays a compiled journey, with no LLM involved, and stops at the first
 * step that fails. Never throws; `page` should be a fresh one.
 */
export async function replayJourney(
  page: Page,
  journey: CompiledJourney,
  options: ReplayOptions = {},
): Promise<ReplayResult> {
  const { secrets = {}, runId = newRunId(), onStep } = options;
  const stepTimeoutMs = options.stepTimeoutMs ?? STEP_TIMEOUT_MS;
  const journeyTimeoutMs = options.journeyTimeoutMs ?? JOURNEY_TIMEOUT_MS;

  const startedAt = performance.now();
  const elapsedMs = () => Math.round(performance.now() - startedAt);
  const ran: ReplayedStep[] = [];
  const report = () => ({
    durationMs: elapsedMs(),
    runId,
    steps: journey.steps.map(
      ({ index }): ReplayedStep =>
        ran[index] ?? { index, status: "skipped", durationMs: 0 },
    ),
  });

  const missing = journey.requiredSecrets.filter(
    (name) => secrets[name] === undefined,
  );
  if (missing.length > 0) {
    return {
      ...report(),
      status: "errored",
      message: `Missing secret(s): ${missing.join(", ")}`,
    };
  }

  // After a crash the page isn't "closed", but nothing on it works anymore.
  let crashed = false;
  page.once("crash", () => {
    crashed = true;
  });

  try {
    for (const step of journey.steps) {
      const stepStartedAt = elapsedMs();
      const remainingMs = journeyTimeoutMs - stepStartedAt;
      const result: StepResult =
        remainingMs <= 0
          ? failed(
              "timeout",
              `The journey took longer than ${journeyTimeoutMs / 1000}s`,
            )
          : await replayStep(page, step, {
              secrets,
              runId,
              timeoutMs: Math.min(stepTimeoutMs, remainingMs),
            });
      if (crashed) throw new Error("The browser page crashed");

      ran.push({
        index: step.index,
        status: result.ok ? "passed" : "failed",
        // Including the wait for the page, which execute doesn't count.
        durationMs: elapsedMs() - stepStartedAt,
      });

      if (!result.ok) {
        // Messages quote the page, and end up in alerts and the database.
        result.error.message = redactSecrets(result.error.message, secrets);
        onStep?.(step, result);
        return {
          ...report(),
          status: "failed",
          failure: {
            stepIndex: step.index,
            intent: step.intent,
            ...result.error,
          },
        };
      }
      onStep?.(step, result);
    }
    return { ...report(), status: "passed" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ...report(),
      status: "errored",
      message: redactSecrets(message, secrets),
    };
  }
}

async function replayStep(
  page: Page,
  step: CompiledStep,
  options: {
    secrets: Record<string, string>;
    runId: string;
    timeoutMs: number;
  },
): Promise<StepResult> {
  const { secrets, runId, timeoutMs } = options;

  // Leaving the page anyway, so there's nothing to wait for.
  if (step.action.type !== "navigate") await settle(page);

  const urlBefore = page.url();
  // Listening from before the action, so a fast response isn't missed.
  const watch = watchResponses(page, step.responses);
  let result: StepResult;
  try {
    result = await execute(page, step.action, {
      secrets,
      runId,
      timeoutMs,
      navigationTimeoutMs: timeoutMs,
    });
    if (!result.ok) return result;
    const problem = await watch.check(timeoutMs);
    if (problem !== undefined) return failed("assertion_failed", problem);
  } finally {
    watch.stop();
  }
  if (!step.changesUrl) return result;

  try {
    await page.waitForURL((url) => pageKey(url.href) !== pageKey(urlBefore), {
      timeout: timeoutMs,
      waitUntil: "commit",
    });
    return result;
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    return failed(
      "timeout",
      `Should have led to another page, but stayed on ${pageKey(urlBefore)}`,
    );
  }
}

/**
 * Waits for the page the way the recorder does before each step. Asserts
 * need it too: checked too early, one could pass on the previous page.
 */
async function settle(page: Page): Promise<void> {
  await waitForSettled(page);
  try {
    await stableSnapshot(page);
  } catch (error) {
    // A page we can't snapshot isn't a failure yet; the step itself decides.
    if (page.isClosed()) throw error;
  }
}

function failed(code: StepErrorCode, message: string): StepResult {
  return { ok: false, durationMs: 0, error: { code, message } };
}

function redactSecrets(text: string, secrets: Record<string, string>): string {
  return redactValues(
    text,
    Object.entries(secrets).map(([name, value]) => ({
      value,
      replacement: `{{secrets.${name}}}`,
    })),
  );
}
