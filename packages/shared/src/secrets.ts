/** Matches `{{secrets.<name>}}`. Global: use with replace or matchAll, not test. */
export const SECRET_PLACEHOLDER = /\{\{secrets\.([A-Za-z0-9_]+)\}\}/g;

/** Names of the secrets a text refers to: "{{secrets.password}}" → ["password"]. */
export function secretNamesIn(text: string): string[] {
  return [...text.matchAll(SECRET_PLACEHOLDER)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
}

/**
 * Parses `name=value` command-line flags into secrets by name. Throws on a
 * malformed flag, without repeating it: it may hold a secret.
 */
export function parseSecretFlags(flags: string[]): Record<string, string> {
  const secrets: Record<string, string> = {};
  for (const flag of flags) {
    const match = /^([A-Za-z0-9_]+)=(.*)$/s.exec(flag);
    if (!match?.[1] || match[2] === undefined) {
      throw new Error("--secret must look like name=value (name: A-Z, 0-9, _)");
    }
    secrets[match[1]] = match[2];
  }
  return secrets;
}

export interface Redaction {
  value: string;
  replacement: string;
}

/**
 * Replaces every literal occurrence of each value. Longer values go first so
 * a secret that contains another secret is replaced whole. Also matches the
 * value as it appears inside a quoted YAML string (escaped quotes/backslashes).
 */
export function redactValues(text: string, redactions: Redaction[]): string {
  const sorted = redactions
    .filter((r) => r.value.length > 0)
    .sort((a, b) => b.value.length - a.value.length);

  let result = text;
  for (const { value, replacement } of sorted) {
    const escaped = JSON.stringify(value).slice(1, -1);
    result = result.split(value).join(replacement);
    if (escaped !== value) result = result.split(escaped).join(replacement);
  }
  return result;
}
