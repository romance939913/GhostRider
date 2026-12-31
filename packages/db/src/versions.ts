import type { CompiledJourney } from "@ghostrider/shared";
import { eq, max } from "drizzle-orm";
import type { Transaction } from "./client.js";
import { journeys, journeyVersions } from "./schema.js";

/**
 * Adds a journey's next version and makes it the one that runs. A journey
 * that was waiting for one becomes `ready`; an active or paused one stays so.
 *
 * Needs a transaction: the journey stays locked until it ends, so two
 * recordings finishing together get different version numbers.
 */
export async function addJourneyVersion(
  tx: Transaction,
  version: {
    journeyId: string;
    recordingId: string;
    compiled: CompiledJourney;
    script: string;
  },
) {
  const { journeyId, recordingId, compiled, script } = version;
  const [journey] = await tx
    .select({ status: journeys.status })
    .from(journeys)
    .where(eq(journeys.id, journeyId))
    .for("update");
  if (!journey) throw new Error(`No journey ${journeyId}`);

  const [last] = await tx
    .select({ version: max(journeyVersions.version) })
    .from(journeyVersions)
    .where(eq(journeyVersions.journeyId, journeyId));
  const [added] = await tx
    .insert(journeyVersions)
    .values({
      journeyId,
      recordingId,
      version: (last?.version ?? 0) + 1,
      traceFormatVersion: compiled.source.traceFormatVersion,
      compiledFormatVersion: compiled.compiledFormatVersion,
      steps: compiled,
      script,
    })
    .returning();
  if (!added) throw new Error("The insert returned no row");

  const waiting = journey.status === "draft" || journey.status === "recording";
  await tx
    .update(journeys)
    .set({ activeVersionId: added.id, ...(waiting && { status: "ready" }) })
    .where(eq(journeys.id, journeyId));
  return added;
}
