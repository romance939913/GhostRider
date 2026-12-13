/**
 * How journeys are replayed. Shared by the replay and the generated script,
 * so that both give a site the same chance to work.
 */

/** Responsive sites show different elements at other sizes. */
export const VIEWPORT = { width: 1280, height: 800 };

/** Only failures take this long: everything waits just until it's ready. */
export const STEP_TIMEOUT_MS = 15_000;

export const JOURNEY_TIMEOUT_MS = 60_000;
