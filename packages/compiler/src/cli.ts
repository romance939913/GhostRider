import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Trace } from "@ghostrider/shared";
import { compileTrace } from "./compile.js";

const USAGE = `Usage: pnpm --filter @ghostrider/compiler compile <trace.json>

Compiles a recorded trace into a replayable journey, saved next to it as
<trace>.compiled.json.

Options:
  -h, --help  Show this message.`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    options: { help: { type: "boolean", short: "h", default: false } },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }

  // pnpm can forward a bare "--"; parseArgs drops it.
  const [input] = positionals;
  if (!input) {
    console.error(`Error: no trace file given\n\n${USAGE}`);
    return 1;
  }

  // pnpm --filter runs in the package folder; INIT_CWD is where you typed it.
  const tracePath = resolve(process.env.INIT_CWD ?? process.cwd(), input);
  const trace = Trace.parse(JSON.parse(await readFile(tracePath, "utf8")));
  const result = compileTrace(trace);
  if (!result.ok) {
    console.error(`Error: ${result.error.code}: ${result.error.message}`);
    return 1;
  }

  const { journey, warnings } = result;
  console.log(`Goal: ${journey.goal}\n`);
  for (const step of journey.steps) {
    console.log(`${String(step.index).padStart(2)}. ${step.intent}`);
  }
  if (journey.requiredSecrets.length > 0) {
    console.log(`\nSecrets: ${journey.requiredSecrets.join(", ")}`);
  }
  if (warnings.length > 0) console.log("");
  for (const warning of warnings) {
    console.log(`⚠ ${warning.code}: ${warning.message}`);
  }

  const outPath = `${tracePath.replace(/\.json$/, "")}.compiled.json`;
  await writeFile(outPath, `${JSON.stringify(journey, null, 2)}\n`);
  console.log(`\nCompiled: ${outPath}`);
  return 0;
}

process.exitCode = await main();
