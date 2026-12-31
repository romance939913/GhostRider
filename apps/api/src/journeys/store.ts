import { randomBytes } from "node:crypto";
import { compileTrace, generateScript } from "@ghostrider/compiler";
import {
  addJourneyVersion,
  and,
  type Db,
  desc,
  eq,
  journeys,
  journeyVersions,
  ne,
  recordings,
  sites,
  type Transaction,
} from "@ghostrider/db";
import {
  CompiledJourney,
  type CreateJourney,
  type ImportedRecording,
  type Journey,
  type JourneyDetail,
  type Trace,
  type UpdateJourney,
} from "@ghostrider/shared";
import { HttpError, notFound } from "../errors.js";

// Every function takes the user's id and only sees that user's journeys.
// Someone else's journey is "not found", so its existence isn't revealed.

export async function listJourneys(db: Db, userId: string): Promise<Journey[]> {
  const rows = await db
    .select()
    .from(journeys)
    .innerJoin(sites, eq(sites.id, journeys.siteId))
    .where(and(eq(journeys.userId, userId), ne(journeys.status, "archived")))
    .orderBy(desc(journeys.createdAt));
  return rows.map((row) => toJourney(row.journeys, row.sites));
}

export async function getJourney(
  db: Db | Transaction,
  userId: string,
  id: string,
): Promise<JourneyDetail> {
  const [row] = await db
    .select()
    .from(journeys)
    .innerJoin(sites, eq(sites.id, journeys.siteId))
    .leftJoin(journeyVersions, eq(journeyVersions.id, journeys.activeVersionId))
    .where(and(eq(journeys.id, id), eq(journeys.userId, userId)));
  if (!row) throw notFound("Journey");
  return {
    ...toJourney(row.journeys, row.sites),
    activeVersion: row.journey_versions && toVersion(row.journey_versions),
  };
}

export async function createJourney(
  db: Db,
  userId: string,
  values: CreateJourney,
): Promise<JourneyDetail> {
  return db.transaction(async (tx) => {
    const siteId = await siteFor(tx, userId, values.startUrl);
    const [created] = await tx
      .insert(journeys)
      .values({ ...values, userId, siteId })
      .returning({ id: journeys.id });
    if (!created) throw new Error("The insert returned no row");
    return getJourney(tx, userId, created.id);
  });
}

export async function updateJourney(
  db: Db,
  userId: string,
  id: string,
  changes: UpdateJourney,
): Promise<JourneyDetail> {
  return db.transaction(async (tx) => {
    const journey = await lockJourney(tx, userId, id);
    const { startUrl, goal } = changes;
    const newRecordingNeeded =
      (startUrl !== undefined && startUrl !== journey.startUrl) ||
      (goal !== undefined && goal !== journey.goal);
    if (newRecordingNeeded && journey.status !== "draft") {
      throw new HttpError(
        409,
        "ALREADY_RECORDED",
        "The start URL and goal can't change once a journey is recorded. Create a new journey instead.",
      );
    }
    await tx
      .update(journeys)
      .set({
        ...changes,
        ...(startUrl && { siteId: await siteFor(tx, userId, startUrl) }),
      })
      .where(eq(journeys.id, id));
    return getJourney(tx, userId, id);
  });
}

/** Hides a journey and keeps its history. There's no way back in v1. */
export async function archiveJourney(
  db: Db,
  userId: string,
  id: string,
): Promise<void> {
  const archived = await db
    .update(journeys)
    .set({ status: "archived" })
    .where(and(eq(journeys.id, id), eq(journeys.userId, userId)))
    .returning({ id: journeys.id });
  if (archived.length === 0) throw notFound("Journey");
}

/**
 * Turns a recording made elsewhere (the CLI) into the journey's next version.
 * Compiles the trace here, so a version is always our compiler's output.
 */
export async function importRecording(
  db: Db,
  userId: string,
  id: string,
  trace: Trace,
): Promise<ImportedRecording> {
  const compiled = compileTrace(trace);
  if (!compiled.ok) {
    const { code, message } = compiled.error;
    throw new HttpError(422, code.toUpperCase(), message);
  }
  const { journey: steps, warnings } = compiled;

  return db.transaction(async (tx) => {
    const journey = await lockJourney(tx, userId, id);
    // Otherwise the journey would say one thing and check another.
    if (
      new URL(trace.startUrl).href !== journey.startUrl ||
      trace.goal.trim() !== journey.goal
    ) {
      throw new HttpError(
        422,
        "RECORDING_MISMATCH",
        "The recording was made for another start URL or goal.",
      );
    }

    const [recording] = await tx
      .insert(recordings)
      .values({
        journeyId: id,
        status: trace.outcome.status,
        model: `${trace.model.provider}/${trace.model.name}`,
        stepCount: trace.steps.length,
        inputTokens: trace.totals.inputTokens,
        outputTokens: trace.totals.outputTokens,
        costMicrousd: Math.round((trace.totals.costUsd ?? 0) * 1_000_000),
        startedAt: new Date(trace.startedAt),
        finishedAt: new Date(trace.finishedAt),
      })
      .returning({ id: recordings.id, status: recordings.status });
    if (!recording) throw new Error("The insert returned no row");

    await addJourneyVersion(tx, {
      journeyId: id,
      recordingId: recording.id,
      compiled: steps,
      script: generateScript(steps),
    });
    return {
      recording,
      journey: await getJourney(tx, userId, id),
      warnings: warnings.map(({ code, message }) => ({ code, message })),
    };
  });
}

/** The user's journey, locked until the transaction ends. Not an archived one. */
async function lockJourney(tx: Transaction, userId: string, id: string) {
  const [journey] = await tx
    .select()
    .from(journeys)
    .where(and(eq(journeys.id, id), eq(journeys.userId, userId)))
    .for("update");
  if (!journey) throw notFound("Journey");
  if (journey.status === "archived") {
    throw new HttpError(409, "ARCHIVED", "This journey is archived.");
  }
  return journey;
}

/** The user's site for a URL, added (unverified) the first time it's used. */
async function siteFor(tx: Transaction, userId: string, url: string) {
  const domain = new URL(url).hostname;
  await tx
    .insert(sites)
    .values({
      userId,
      domain,
      verificationToken: randomBytes(24).toString("base64url"),
    })
    .onConflictDoNothing({ target: [sites.userId, sites.domain] });
  const [site] = await tx
    .select({ id: sites.id })
    .from(sites)
    .where(and(eq(sites.userId, userId), eq(sites.domain, domain)));
  if (!site) throw new Error(`No site for ${domain}`);
  return site.id;
}

function toJourney(
  journey: typeof journeys.$inferSelect,
  site: typeof sites.$inferSelect,
): Journey {
  return {
    id: journey.id,
    name: journey.name,
    startUrl: journey.startUrl,
    goal: journey.goal,
    status: journey.status,
    intervalMinutes: journey.intervalMinutes,
    health: journey.health,
    lastRunAt: journey.lastRunAt?.toISOString() ?? null,
    site: {
      id: site.id,
      domain: site.domain,
      verified: site.verifiedAt !== null,
    },
    createdAt: journey.createdAt.toISOString(),
    updatedAt: journey.updatedAt.toISOString(),
  };
}

function toVersion(version: typeof journeyVersions.$inferSelect) {
  const { requiredSecrets, steps } = CompiledJourney.parse(version.steps);
  return {
    id: version.id,
    version: version.version,
    requiredSecrets,
    steps: steps.map(({ index, intent }) => ({ index, intent })),
    script: version.script,
    createdAt: version.createdAt.toISOString(),
  };
}
