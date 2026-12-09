import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

/** Every package `name` depends on, following workspace packages. */
function dependenciesOf(name: string): string[] {
  const { dependencies = {} } = JSON.parse(
    readFileSync(
      new URL(`../../${name}/package.json`, import.meta.url),
      "utf8",
    ),
  ) as { dependencies?: Record<string, string> };

  return Object.keys(dependencies).flatMap((dependency) =>
    dependency.startsWith("@ghostrider/")
      ? [dependency, ...dependenciesOf(dependency.replace("@ghostrider/", ""))]
      : [dependency],
  );
}

// ADR-003: replays never call an LLM. This list is everything a replay can
// import, so adding to it should be a deliberate decision.
it("can't reach an LLM: depends only on these packages", () => {
  expect([...new Set(dependenciesOf("replay"))].sort()).toEqual([
    "@ghostrider/browser",
    "@ghostrider/shared",
    "playwright",
    "zod",
  ]);
});
