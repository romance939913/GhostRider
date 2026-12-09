import type { Page } from "playwright";

const LOAD_TIMEOUT_MS = 10_000;
const NETWORK_IDLE_TIMEOUT_MS = 2_000;
/** How long to wait between snapshots when checking the page is stable. */
const STABLE_INTERVAL_MS = 200;
/** Give up waiting for stability after this (live feeds never stop changing). */
const STABLE_TIMEOUT_MS = 2_000;

/**
 * Best-effort wait for the page to finish loading and go quiet.
 *
 * Neither wait is allowed to fail the observation: pages with long-polling or
 * analytics beacons never reach "networkidle", and a page that is slow to fire
 * "load" is still worth looking at.
 */
export async function waitForSettled(page: Page): Promise<void> {
  await page
    .waitForLoadState("load", { timeout: LOAD_TIMEOUT_MS })
    .catch(() => {});
  await page
    .waitForLoadState("networkidle", { timeout: NETWORK_IDLE_TIMEOUT_MS })
    .catch(() => {});
}

/**
 * Takes snapshots until two in a row are identical (or a time limit).
 *
 * Load events don't cover single-page apps: after a client-side route change
 * the URL updates before the framework re-renders, and a single snapshot can
 * show the previous page. Waiting for the accessibility tree to stop
 * changing catches that, at the cost of ~200ms per step.
 */
export async function stableSnapshot(page: Page): Promise<string> {
  const body = page.locator("body");
  let previous = await body.ariaSnapshot();
  const deadline = Date.now() + STABLE_TIMEOUT_MS;

  while (Date.now() < deadline) {
    await page.waitForTimeout(STABLE_INTERVAL_MS);
    const current = await body.ariaSnapshot();
    if (current === previous) return current;
    previous = current;
  }
  return previous;
}
