import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { launchBrowser } from "@ghostrider/browser";
import { CompiledJourney, parseSecretFlags } from "@ghostrider/shared";
import { replayJourney } from "./replay.js";

const USAGE = `Usage: pnpm --filter @ghostrider/replay replay <journey.compiled.json> [options]

Replays a compiled journey in a fresh browser, with no LLM involved.
Exits with 0 only if every run passed.

Options:
  --repeat    Replay N times in a row (default 1).
  --secret    name=value, repeatable.
  --headed    Show the browser window.
  -h, --help  Show this message.`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    options: {
      repeat: { type: "string", default: "1" },
      secret: { type: "string", multiple: true, default: [] },
      headed: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }

  const [input] = positionals;
  const repeat = Number(values.repeat);
  if (!input) {
    console.error(`Error: no journey file given\n\n${USAGE}`);
    return 1;
  }
  if (!Number.isInteger(repeat) || repeat < 1) {
    console.error("Error: --repeat must be a positive integer");
    return 1;
  }
  const secrets = parseSecretFlags(values.secret);

  // pnpm --filter runs in the package folder; INIT_CWD is where you typed it.
  const path = resolve(process.env.INIT_CWD ?? process.cwd(), input);
  const journey = CompiledJourney.parse(
    JSON.parse(await readFile(path, "utf8")),
  );
  console.log(`Goal: ${journey.goal}\n`);

  const durations: number[] = [];
  let passed = 0;
  for (let run = 1; run <= repeat; run++) {
    const session = await launchBrowser({ headed: values.headed });
    try {
      const result = await replayJourney(session.page, journey, {
        secrets,
        // Steps only for a single run; ten runs of them would be noise.
        onStep:
          repeat > 1
            ? undefined
            : (step, { ok }) =>
                console.log(
                  `${ok ? "✓" : "✗"} ${String(step.index).padStart(2)}. ${step.intent}`,
                ),
      });

      durations.push(result.durationMs);
      if (result.status === "passed") passed += 1;
      console.log(
        `${result.status === "passed" ? "✅" : "❌"} run ${run}/${repeat}  ${result.status}  ${seconds(result.durationMs)}`,
      );
      if (result.status === "failed") {
        const { stepIndex, intent, code, message } = result.failure;
        console.log(`   step ${stepIndex} "${intent}": ${code}: ${message}`);
      } else if (result.status === "errored") {
        console.log(`   ${result.message}`);
      }
    } finally {
      await session.close();
    }
  }

  const average = durations.reduce((a, b) => a + b, 0) / durations.length;
  console.log(
    `\n${passed}/${repeat} passed · avg ${seconds(average)} · slowest ${seconds(Math.max(...durations))} · 0 LLM calls`,
  );
  return passed === repeat ? 0 : 1;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

process.exitCode = await main();
