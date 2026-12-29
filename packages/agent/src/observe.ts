import {
  cleanSnapshotNames,
  stableSnapshot,
  waitForSettled,
} from "@ghostrider/browser";
import {
  RUN_ID_PLACEHOLDER,
  redactValues,
  type TraceObservation,
} from "@ghostrider/shared";
import type { Page } from "playwright";
import { compactSnapshot, DEFAULT_SNAPSHOT_BUDGET_CHARS } from "./snapshot.js";

const MASKED_PASSWORD = "••••••••";

export interface ObserveOptions {
  /** Max snapshot size sent to the model. Defaults to DEFAULT_SNAPSHOT_BUDGET_CHARS. */
  budgetChars?: number;
  /**
   * Secret values by name. Any occurrence in the snapshot is replaced with
   * `{{secrets.<name>}}`, so typed credentials never reach the model or the trace.
   */
  secrets?: Record<string, string>;
  /** Shown as {{run.id}}, so the model refers to it that way. */
  runId?: string;
}

/** What the agent "sees" before choosing its next action. */
export async function observe(
  page: Page,
  options: ObserveOptions = {},
): Promise<TraceObservation> {
  await waitForSettled(page);
  const raw = await stableSnapshot(page);

  // Redact before compaction so a secret can't survive in a shortened line.
  // Playwright includes the value of every input, password fields included.
  const passwordValues = await page
    .locator('input[type="password"]')
    .evaluateAll((inputs) =>
      inputs.map((input) => (input as HTMLInputElement).value),
    );
  const redacted = redactValues(raw, [
    ...Object.entries(options.secrets ?? {}).map(([name, value]) => ({
      value,
      replacement: `{{secrets.${name}}}`,
    })),
    ...(options.runId === undefined
      ? []
      : [{ value: options.runId, replacement: RUN_ID_PLACEHOLDER }]),
    ...passwordValues.map((value) => ({ value, replacement: MASKED_PASSWORD })),
  ]);

  const { snapshot, truncated } = compactSnapshot(
    cleanSnapshotNames(redacted),
    {
      budgetChars: options.budgetChars ?? DEFAULT_SNAPSHOT_BUDGET_CHARS,
    },
  );

  return {
    url: page.url(),
    title: await page.title(),
    snapshot,
    snapshotChars: raw.length,
    truncated,
  };
}
