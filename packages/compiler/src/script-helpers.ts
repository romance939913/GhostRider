/**
 * Functions the generated script needs where Playwright has no direct
 * equivalent of what a replay does. Each mirrors code in packages/browser or
 * packages/replay; script.test.ts checks that they agree.
 *
 * They're the source text of a script, so no backticks or template
 * placeholders (and String.raw if there's a backslash). Scripts only include
 * the ones they use.
 */
export const SCRIPT_HELPERS = {
  secret: `
/** A secret, from the environment: "password" is SECRET_PASSWORD. */
function secret(name: string): string {
  const variable = "SECRET_" + name.toUpperCase();
  const value = process.env[variable];
  if (value === undefined) throw new Error("Set " + variable);
  return value;
}`,

  named: String.raw`
/** Exactly this accessible name, except for icon-font characters. */
function named(name: string): RegExp {
  const icons = "[\\s\\uE000-\\uF8FF]*";
  const words = name
    .split(/[\s\uE000-\uF8FF]+/)
    .filter((word) => word !== "")
    .map((word) => word.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&"));
  return new RegExp("^" + icons + words.join("\\s+") + icons + "$");
}`,

  near: String.raw`
/** The one match with this text next to it, e.g. in the same product tile. */
async function near(matches: Locator, text: string): Promise<Locator> {
  const normalize = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  let found: number[] = [];
  await expect(async () => {
    // The text around each match, up to where the next match's begins.
    const cards = await matches.evaluateAll((elements) =>
      elements.map((element) => {
        let card = element;
        while (
          card.parentElement &&
          !elements.some((e) => e !== element && card.parentElement?.contains(e))
        ) {
          card = card.parentElement;
        }
        return (card as HTMLElement).innerText;
      }),
    );
    found = cards.flatMap((card, i) =>
      cards.length > 1 && normalize(card).includes(normalize(text)) ? [i] : [],
    );
    expect(found, "matches near " + text).toHaveLength(1);
  }).toPass({ timeout });
  return matches.nth(found[0] ?? 0);
}`,

  expectResponses: String.raw`
/**
 * Does something that must send these requests, e.g. "POST https://…/api/*",
 * and get a success back (below 400). "*" stands for one path segment.
 */
async function expectResponses(
  page: Page,
  requests: string[],
  act: () => Promise<void>,
): Promise<void> {
  const answers = requests.map((request) => {
    const [method, pattern = ""] = request.split(" ");
    const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/]+/i.exec(pattern)?.[0] ?? "";
    const wanted = pattern.slice(origin.length).split("/");
    const matches = (url: URL) => {
      const actual = url.pathname.split("/");
      return (
        url.origin === origin.toLowerCase() &&
        wanted.length === actual.length &&
        wanted.every((segment, i) => segment === "*" || segment === actual[i])
      );
    };
    // Settled, not awaited yet: the request is only sent by act().
    return page
      .waitForResponse(
        (response) =>
          response.request().method() === method &&
          matches(new URL(response.url())),
        { timeout },
      )
      .then(
        (response) => ({ request, status: response.status() }),
        () => ({ request, status: undefined }),
      );
  });
  await act();
  for (const { request, status } of await Promise.all(answers)) {
    expect(status, request + " was never answered").toBeDefined();
    expect(status, request + " failed").toBeLessThan(400);
  }
}`,

  toNewPage: `
/** Does something that must lead to another page (another URL). */
async function toNewPage(page: Page, act: () => Promise<void>): Promise<void> {
  const withoutQuery = (url: string) => {
    const parsed = new URL(url);
    parsed.search = "";
    return parsed.href;
  };
  const before = withoutQuery(page.url());
  await act();
  await page.waitForURL((url) => withoutQuery(url.href) !== before, {
    timeout,
    waitUntil: "commit",
  });
}`,

  expectVisible: `
/** At least one match is visible. */
async function expectVisible(matches: Locator): Promise<void> {
  await expect(matches.filter({ visible: true }).first()).toBeVisible();
}`,

  expectValue: `
/** A field's value or, for a dropdown, the label of its selected option. */
async function expectValue(field: Locator, value: string): Promise<void> {
  const shownValue = () =>
    field.evaluate((el) => {
      if (el instanceof HTMLSelectElement) {
        return el.selectedOptions[0]?.label.trim() ?? "";
      }
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        return el.value;
      }
      return el.textContent?.trim() ?? "";
    });
  await expect.poll(shownValue, { timeout }).toBe(value);
}`,
} as const;

export type ScriptHelper = keyof typeof SCRIPT_HELPERS;
