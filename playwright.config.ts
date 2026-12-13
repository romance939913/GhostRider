import { defineConfig } from "@playwright/test";

/** Runs the scripts the compiler generates: pnpm exec playwright test <name> */
export default defineConfig({
  testDir: "traces",
  testMatch: "**/*.spec.ts",
  outputDir: "traces/.playwright",
});
