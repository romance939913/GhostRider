import type { CompileWarning } from "@ghostrider/compiler";

/** How one recorded journey did when its compiled version was replayed N times. */
export interface ReplayEvalResult {
  journeyId: string;
  /** Why it couldn't be replayed at all: no recording, or it didn't compile. */
  skipped?: string;
  runs: number;
  passed: number;
  steps: number;
  /** Requests the journey expects to succeed (network asserts). */
  responses: number;
  usesRunId: boolean;
  warnings: CompileWarning[];
  durationsMs: number[];
  /** Failures and errors, each with how often it happened. */
  problems: Array<{ problem: string; count: number }>;
}

export interface ReplayReportMeta {
  date: string;
  commit: string;
  tracesDir: string;
}

/** Did every journey pass every run? This is M2's bar. */
export function allPassed(results: ReplayEvalResult[]): boolean {
  return (
    results.length > 0 &&
    results.every((r) => r.skipped === undefined && r.passed === r.runs)
  );
}

export function renderReplayReport(
  results: ReplayEvalResult[],
  meta: ReplayReportMeta,
): string {
  const runs = results.reduce((sum, r) => sum + r.runs, 0);
  const passed = results.reduce((sum, r) => sum + r.passed, 0);
  const all = results.flatMap((r) => r.durationsMs);

  const rows = results.map((r) =>
    [
      r.journeyId,
      r.skipped !== undefined
        ? "⚠️ skipped"
        : `${r.passed === r.runs ? "✅" : "❌"} ${r.passed}/${r.runs}`,
      String(r.steps),
      String(r.responses),
      r.usesRunId ? "yes" : "",
      seconds(average(r.durationsMs)),
      seconds(Math.max(0, ...r.durationsMs)),
      escapeCell(
        [
          r.skipped,
          ...r.problems.map(({ problem, count }) => `${count}× ${problem}`),
          ...r.warnings.map((w) => `warning ${w.code}`),
        ]
          .filter((note) => note !== undefined)
          .join("; "),
      ),
    ].join(" | "),
  );

  return [
    `# Replay eval: ${meta.date}`,
    "",
    `Commit \`${meta.commit}\` · recordings from \`${meta.tracesDir}\``,
    "",
    `**${allPassed(results) ? "Every journey passed every run" : "Not every run passed"}** · ${passed}/${runs} runs · avg ${seconds(average(all))} per run · **0 LLM calls** (no API key in the process; \`packages/replay\` can't import an LLM client)`,
    "",
    "| Journey | Passed | Steps | Network checks | Run id | Avg | Slowest | Notes |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map((row) => `| ${row} |`),
    "",
  ].join("\n");
}

function average(values: number[]): number {
  return values.length === 0
    ? 0
    : values.reduce((sum, v) => sum + v, 0) / values.length;
}

function seconds(ms: number): string {
  return ms === 0 ? "" : `${(ms / 1000).toFixed(1)}s`;
}

function escapeCell(text: string): string {
  return text.replace(/\s+/g, " ").replace(/\|/g, "\\|");
}
