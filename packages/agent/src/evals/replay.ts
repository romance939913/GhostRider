import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { launchBrowser } from "@ghostrider/browser";
import { compileTrace, generateScript } from "@ghostrider/compiler";
import { replayJourney } from "@ghostrider/replay";
import { Trace, usesRunId } from "@ghostrider/shared";
import { gitCommit } from "./git.js";
import { EVAL_JOURNEYS } from "./journeys.js";
import {
  allPassed,
  type ReplayEvalResult,
  renderReplayReport,
} from "./replay-report.js";

/**
 * M2's acceptance check: compile the eval set's recordings and replay each
 * one N times in a row, with no LLM.
 *
 * No --env-file in the package script, and the key is removed below: with no
 * API key in the process, a call to the model couldn't succeed even by
 * accident.
 */
delete process.env.ANTHROPIC_API_KEY;

const RESULTS_DIR = new URL("../../eval-results/", import.meta.url);
const TRACES_DIR = new URL("../../../../traces/evals/", import.meta.url);

const USAGE = `Usage: pnpm --filter @ghostrider/agent eval:replay [options]

Compiles each succeeded eval recording and replays it N times in a row with
no LLM, then writes a report to packages/agent/eval-results/replay-*.md.
Exits with 0 only if every journey passed every run.

Options:
  --traces    Folder of recordings (default: the newest in traces/evals/).
  --repeat    Replays per journey (default 10).
  --only      Comma-separated journey ids (default: all that should succeed).
  --headed    Show the browser window.
  -h, --help  Show this message.`;

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      traces: { type: "string" },
      repeat: { type: "string", default: "10" },
      only: { type: "string" },
      headed: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }

  const repeat = Number(values.repeat);
  if (!Number.isInteger(repeat) || repeat < 1) {
    console.error("Error: --repeat must be a positive integer");
    return 1;
  }
  // pnpm --filter runs in the package folder; INIT_CWD is where you typed it.
  const tracesDir = values.traces
    ? pathToFileURL(
        `${resolve(process.env.INIT_CWD ?? process.cwd(), values.traces)}/`,
      )
    : await newestTracesDir();
  if (!tracesDir) {
    console.error("Error: no recordings in traces/evals/. Run the eval first.");
    return 1;
  }

  const only = values.only?.split(",").map((id) => id.trim());
  // A journey that must fail has nothing to replay.
  const journeys = EVAL_JOURNEYS.filter(
    (j) => j.expect.status === "succeeded" && (!only || only.includes(j.id)),
  );

  console.log(
    `Replaying ${journeys.length} journeys × ${repeat} from ${tracesDir.pathname}\n`,
  );
  const results: ReplayEvalResult[] = [];
  for (const journey of journeys) {
    const result = await replayEval(journey.id, tracesDir, {
      repeat,
      secrets: journey.secrets ?? {},
      headed: values.headed,
    });
    results.push(result);
    console.log(
      result.skipped !== undefined
        ? `⚠️  ${journey.id.padEnd(32)} skipped: ${result.skipped}`
        : `${result.passed === result.runs ? "✅" : "❌"} ${journey.id.padEnd(32)} ${result.passed}/${result.runs}`,
    );
    for (const { problem, count } of result.problems) {
      console.log(`   ${count}× ${problem}`);
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const report = renderReplayReport(results, {
    date: new Date().toISOString().slice(0, 16).replace("T", " "),
    commit: gitCommit(),
    tracesDir: tracesDir.pathname.replace(/^.*\/(traces\/)/, "$1"),
  });
  await mkdir(RESULTS_DIR, { recursive: true });
  const reportFile = new URL(`replay-${stamp}.md`, RESULTS_DIR);
  await writeFile(reportFile, report);

  console.log(`\nReport: ${reportFile.pathname}`);
  return allPassed(results) ? 0 : 1;
}

async function replayEval(
  journeyId: string,
  tracesDir: URL,
  options: { repeat: number; secrets: Record<string, string>; headed: boolean },
): Promise<ReplayEvalResult> {
  const result: ReplayEvalResult = {
    journeyId,
    runs: 0,
    passed: 0,
    steps: 0,
    responses: 0,
    usesRunId: false,
    warnings: [],
    durationsMs: [],
    problems: [],
  };

  const traceFile = new URL(`${journeyId}.json`, tracesDir);
  if (!existsSync(traceFile)) return { ...result, skipped: "no recording" };
  const compiled = compileTrace(
    Trace.parse(JSON.parse(await readFile(traceFile, "utf8"))),
  );
  if (!compiled.ok) {
    return { ...result, skipped: `didn't compile: ${compiled.error.code}` };
  }

  const { journey, warnings } = compiled;
  // Next to the recording, like the compile CLI, to read or run by hand.
  const base = traceFile.pathname.replace(/\.json$/, "");
  await writeFile(
    `${base}.compiled.json`,
    `${JSON.stringify(journey, null, 2)}\n`,
  );
  await writeFile(`${base}.spec.ts`, generateScript(journey));

  result.steps = journey.steps.length;
  result.responses = journey.steps.flatMap((s) => s.responses).length;
  result.usesRunId = usesRunId(journey.steps);
  result.warnings = warnings;

  const problems = new Map<string, number>();
  for (let run = 0; run < options.repeat; run++) {
    // A fresh browser per run, like a scheduled run.
    const session = await launchBrowser({ headed: options.headed });
    try {
      const replay = await replayJourney(session.page, journey, {
        secrets: options.secrets,
      });
      result.runs += 1;
      result.durationsMs.push(replay.durationMs);
      if (replay.status === "passed") {
        result.passed += 1;
        continue;
      }
      const problem =
        replay.status === "failed"
          ? `step ${replay.failure.stepIndex} "${replay.failure.intent}": ${replay.failure.code}: ${replay.failure.message}`
          : `errored: ${replay.message}`;
      problems.set(problem, (problems.get(problem) ?? 0) + 1);
    } finally {
      await session.close();
    }
  }
  result.problems = [...problems].map(([problem, count]) => ({
    problem,
    count,
  }));
  return result;
}

/** The newest folder in traces/evals/ that has recordings in it. */
async function newestTracesDir(): Promise<URL | undefined> {
  if (!existsSync(TRACES_DIR)) return undefined;
  const folders = (await readdir(TRACES_DIR, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse();
  for (const folder of folders) {
    const dir = new URL(`${folder}/`, TRACES_DIR);
    const files = await readdir(dir);
    if (files.some((file) => /^[\w-]+\.json$/.test(file))) return dir;
  }
  return undefined;
}

process.exitCode = await main();
