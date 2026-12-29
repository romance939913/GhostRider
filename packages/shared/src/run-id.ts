/**
 * The run id: a value that's new on every run, for anything a journey must
 * create fresh each time, such as a signup email (ghost+{{run.id}}@…) or a
 * username. Steps refer to it as {{run.id}}, typed or asserted, so a later
 * step can check the value an earlier one entered.
 */
export const RUN_ID_PLACEHOLDER = "{{run.id}}";

export const RUN_ID_LENGTH = 10;

/** 10 lowercase hex characters: fine in an email, a URL or a username. */
export function newRunId(): string {
  return globalThis.crypto
    .randomUUID()
    .replace(/-/g, "")
    .slice(0, RUN_ID_LENGTH);
}

/** Does any text in `value` (an action, say) use the run id? */
export function usesRunId(value: unknown): boolean {
  return JSON.stringify(value).includes(RUN_ID_PLACEHOLDER);
}

/** A copy of `value` with every {{run.id}} in its texts replaced by `runId`. */
export function fillRunId<T>(value: T, runId: string): T {
  return JSON.parse(JSON.stringify(value), (_key, text: unknown) =>
    typeof text === "string"
      ? text.replaceAll(RUN_ID_PLACEHOLDER, runId)
      : text,
  ) as T;
}
