/** Matches `{{secrets.<name>}}`. Global: use with replace or matchAll, not test. */
export const SECRET_PLACEHOLDER = /\{\{secrets\.([A-Za-z0-9_]+)\}\}/g;

/** Names of the secrets a text refers to: "{{secrets.password}}" → ["password"]. */
export function secretNamesIn(text: string): string[] {
  return [...text.matchAll(SECRET_PLACEHOLDER)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
}
