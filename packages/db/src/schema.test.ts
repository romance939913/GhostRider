import { CompiledJourney, newRunId } from "@ghostrider/shared";
import { desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  journeys,
  journeyVersions,
  recordings,
  runSteps,
  runs,
  sites,
  users,
} from "./schema.js";
import { createTestDatabase, type TestDatabase } from "./testing.js";

let test: TestDatabase;
let db: TestDatabase["db"];

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.db;
});

afterAll(async () => {
  await test?.drop();
});

const compiled = CompiledJourney.parse({
  compiledFormatVersion: 1,
  source: {
    traceId: "0193b5a0-0000-7000-8000-000000000000",
    traceFormatVersion: 1,
  },
  goal: "Check the home page loads",
  requiredSecrets: [],
  steps: [
    {
      index: 0,
      intent: "Open the start page",
      action: { type: "navigate", url: "https://example.com" },
      changesUrl: false,
      responses: [],
      traceStep: null,
    },
    {
      index: 1,
      intent: "Check the URL",
      action: {
        type: "assert",
        assertion: { kind: "urlMatches", pattern: "example" },
      },
      changesUrl: false,
      responses: [],
      traceStep: 0,
    },
  ],
});

/** The only row an insert or update returned. */
function only<T>(rows: T[]): T {
  const [row] = rows;
  if (!row || rows.length > 1) {
    throw new Error(`expected 1 row, got ${rows.length}`);
  }
  return row;
}

async function addUser(email = `${newRunId()}@example.com`) {
  return only(
    await db.insert(users).values({ name: "Ada", email }).returning(),
  );
}

async function addSite(userId: string, domain = "example.com") {
  return only(
    await db
      .insert(sites)
      .values({ userId, domain, verificationToken: "token" })
      .returning(),
  );
}

/** A new user's journey, with one version and ready to run. */
async function addJourney() {
  const user = await addUser();
  const site = await addSite(user.id);
  const draft = only(
    await db
      .insert(journeys)
      .values({
        userId: user.id,
        siteId: site.id,
        name: "Home",
        startUrl: "https://example.com",
        goal: compiled.goal,
      })
      .returning(),
  );
  const recording = only(
    await db
      .insert(recordings)
      .values({
        journeyId: draft.id,
        model: "fake",
        status: "succeeded",
        finishedAt: new Date(),
      })
      .returning(),
  );
  const version = only(
    await db
      .insert(journeyVersions)
      .values({
        journeyId: draft.id,
        recordingId: recording.id,
        version: 1,
        traceFormatVersion: 1,
        compiledFormatVersion: 1,
        steps: compiled,
        script: "// script",
      })
      .returning(),
  );
  const journey = only(
    await db
      .update(journeys)
      .set({ status: "ready", activeVersionId: version.id })
      .where(eq(journeys.id, draft.id))
      .returning(),
  );
  return { user, site, journey, recording, version };
}

type Seeded = Awaited<ReturnType<typeof addJourney>>;

function newRun(
  { journey, version }: Pick<Seeded, "journey" | "version">,
  values: Partial<typeof runs.$inferInsert> = {},
) {
  return db
    .insert(runs)
    .values({
      journeyId: journey.id,
      journeyVersionId: version.id,
      jobId: newRunId(),
      trigger: "manual",
      ...values,
    })
    .returning();
}

/** The constraint a write broke, or undefined if it went through. */
async function brokenConstraint(write: PromiseLike<unknown>) {
  try {
    await write;
    return undefined;
  } catch (error) {
    // Drizzle wraps the Postgres error, which names the constraint.
    const cause = (error as Error).cause as { constraint?: string } | undefined;
    if (!cause?.constraint) throw error;
    return cause.constraint;
  }
}

describe("a journey's rows", () => {
  it("stores a compiled journey and reads back the same one", async () => {
    const { version } = await addJourney();
    const row = only(
      await db
        .select()
        .from(journeyVersions)
        .where(eq(journeyVersions.id, version.id)),
    );
    expect(row.steps).toEqual(compiled);
  });

  it("deletes everything a user owns along with the user", async () => {
    const seeded = await addJourney();
    const run = only(
      await newRun(seeded, { status: "passed", finishedAt: new Date() }),
    );
    await db.insert(runSteps).values({
      runId: run.id,
      attempt: 1,
      stepIndex: 0,
      status: "passed",
      durationMs: 5,
    });
    await db
      .update(journeys)
      .set({ lastPassingRunId: run.id })
      .where(eq(journeys.id, seeded.journey.id));

    await db.delete(users).where(eq(users.id, seeded.user.id));

    expect(await db.$count(journeys, eq(journeys.id, seeded.journey.id))).toBe(
      0,
    );
    expect(
      await db.$count(
        journeyVersions,
        eq(journeyVersions.id, seeded.version.id),
      ),
    ).toBe(0);
    expect(await db.$count(runs, eq(runs.id, run.id))).toBe(0);
    expect(await db.$count(runSteps, eq(runSteps.runId, run.id))).toBe(0);
  });
});

describe("ownership", () => {
  it("rejects a journey on another user's site", async () => {
    const stranger = await addUser();
    const { site } = await addJourney();
    const write = db.insert(journeys).values({
      userId: stranger.id,
      siteId: site.id,
      name: "Not mine",
      startUrl: "https://example.com",
      goal: "Look around",
    });
    expect(await brokenConstraint(write)).toBe("journeys_site_fk");
  });

  it("rejects a run of another journey's version", async () => {
    const { journey } = await addJourney();
    const { version } = await addJourney();
    expect(await brokenConstraint(newRun({ journey, version }))).toBe(
      "runs_journey_version_fk",
    );
  });

  it("rejects another journey's version as the active one", async () => {
    const { journey } = await addJourney();
    const { version } = await addJourney();
    const write = db
      .update(journeys)
      .set({ activeVersionId: version.id })
      .where(eq(journeys.id, journey.id));
    expect(await brokenConstraint(write)).toBe("journeys_active_version_fk");
  });
});

describe("uniqueness", () => {
  it("treats emails that differ only in case as the same", async () => {
    const name = newRunId();
    await addUser(`${name}@example.com`);
    expect(
      await brokenConstraint(addUser(`${name.toUpperCase()}@Example.com`)),
    ).toBe("users_email_lower_unique");
  });

  it("lets two users add the same domain, but not one user twice", async () => {
    const [ada, bob] = [await addUser(), await addUser()];
    await addSite(ada.id);
    await addSite(bob.id);
    expect(await brokenConstraint(addSite(ada.id))).toBe(
      "sites_user_id_domain_unique",
    );
  });

  it("creates one run per job, even when two workers race", async () => {
    const { journey, version } = await addJourney();
    const values = {
      journeyId: journey.id,
      journeyVersionId: version.id,
      jobId: newRunId(),
      trigger: "schedule" as const,
    };
    const insert = () =>
      db.insert(runs).values(values).onConflictDoNothing().returning();
    const inserted = await Promise.all([insert(), insert(), insert()]);
    expect(inserted.flat()).toHaveLength(1);
  });
});

describe("states", () => {
  it("rejects an unknown status", async () => {
    const seeded = await addJourney();
    const status = "exploded" as "passed";
    expect(
      await brokenConstraint(
        newRun(seeded, { status, finishedAt: new Date() }),
      ),
    ).toBe("runs_status_valid");
  });

  it("requires a version before a journey can run", async () => {
    const { journey } = await addJourney();
    const write = db
      .update(journeys)
      .set({ activeVersionId: null })
      .where(eq(journeys.id, journey.id));
    expect(await brokenConstraint(write)).toBe("journeys_runnable_has_version");
  });

  it("requires an allowed interval before a journey can be active", async () => {
    const { journey } = await addJourney();
    const activate = (intervalMinutes: number | null) =>
      db
        .update(journeys)
        .set({ status: "active", intervalMinutes: intervalMinutes as 5 | null })
        .where(eq(journeys.id, journey.id));
    expect(await brokenConstraint(activate(null))).toBe(
      "journeys_active_has_interval",
    );
    expect(await brokenConstraint(activate(1))).toBe(
      "journeys_interval_minutes_valid",
    );
    expect(await brokenConstraint(activate(15))).toBeUndefined();
  });

  it("requires a finished run to say when it finished", async () => {
    const seeded = await addJourney();
    expect(await brokenConstraint(newRun(seeded, { status: "passed" }))).toBe(
      "runs_finished_at_matches_status",
    );
    expect(
      await brokenConstraint(newRun(seeded, { finishedAt: new Date() })),
    ).toBe("runs_finished_at_matches_status");
  });

  it("requires a failed run, and only a failed one, to name the step", async () => {
    const seeded = await addJourney();
    const finishedAt = new Date();
    expect(
      await brokenConstraint(newRun(seeded, { status: "failed", finishedAt })),
    ).toBe("runs_failed_step_matches_status");
    expect(
      await brokenConstraint(
        newRun(seeded, { status: "errored", finishedAt, failedStepIndex: 1 }),
      ),
    ).toBe("runs_failed_step_matches_status");
    expect(
      await brokenConstraint(
        newRun(seeded, { status: "failed", finishedAt, failedStepIndex: 1 }),
      ),
    ).toBeUndefined();
  });
});

describe("retention", () => {
  it("won't delete a journey's last passing run", async () => {
    const seeded = await addJourney();
    const run = only(
      await newRun(seeded, { status: "passed", finishedAt: new Date() }),
    );
    await db
      .update(journeys)
      .set({ lastPassingRunId: run.id })
      .where(eq(journeys.id, seeded.journey.id));
    expect(
      await brokenConstraint(db.delete(runs).where(eq(runs.id, run.id))),
    ).toBe("journeys_last_passing_run_fk");
  });
});

describe("indexes", () => {
  it("reads run history newest first without sorting", async () => {
    const { journey } = await addJourney();
    const history = db
      .select()
      .from(runs)
      .where(eq(runs.journeyId, journey.id))
      .orderBy(desc(runs.createdAt))
      .limit(20);
    // Tiny tables are always scanned, so ask what a big one would do.
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      await tx.execute(sql`SET LOCAL enable_bitmapscan = off`);
      const { rows } = await tx.execute(sql`EXPLAIN ${history}`);
      return rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("runs_journey_id_created_at_idx");
    expect(plan).not.toContain("Sort");
  });
});
