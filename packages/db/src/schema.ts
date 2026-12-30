import {
  type CompiledJourney,
  IntervalMinutes,
  JourneyHealth,
  JourneyStatus,
  MAX_JOURNEY_ATTEMPTS,
  RecordingStatus,
  RunStatus,
  RunStepStatus,
  RunTrigger,
  SiteVerificationMethod,
} from "@ghostrider/shared";
import { type SQL, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  type PgTableExtraConfigValue,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// Foreign keys inside a journey also carry the owner's id, e.g.
// (journey_version_id, journey_id). A run can then never point at another
// journey's version, nor a journey at another user's site, whatever the code
// does. Each needs a matching unique constraint on the table it points to.

// Indexes for "newest first" are plain ascending ones, which Postgres reads
// backwards. Drizzle's .desc() makes them NULLS LAST, which ORDER BY ... DESC
// can't use.

const id = () => uuid("id").primaryKey().default(sql`uuidv7()`);
const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => timestamptz("created_at").notNull().defaultNow();

/** `column IN (...)`, from the Zod schema that types the column. */
function isOneOf(column: AnyPgColumn, values: readonly (string | number)[]) {
  const list = values.map((v) => (typeof v === "number" ? `${v}` : `'${v}'`));
  return sql`${column} IN (${sql.raw(list.join(", "))})`;
}

/** Both sides are true, or neither is. */
const iff = (a: SQL, b: SQL) => sql`(${a}) = (${b})`;

const updatedAt = () =>
  timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// users, sessions, accounts and verifications belong to Better Auth, which
// reads and writes them by these property names (ADR-008). A test in apps/api
// fails if an upgrade needs a column that isn't here.

export const users = pgTable(
  "users",
  {
    id: id(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  // Ada@x.com and ada@x.com are one account, even if the app forgets to
  // lowercase.
  (t) => [uniqueIndex("users_email_lower_unique").on(sql`lower(${t.email})`)],
);

/** Deleting a row signs that browser out. */
export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: timestamptz("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

/** One way a user signs in: a password now, GitHub from M5. */
export const accounts = pgTable(
  "accounts",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    providerId: text("provider_id").notNull(), // "credential" for a password
    accountId: text("account_id").notNull(), // the user's ID at the provider
    password: text("password"), // scrypt hash
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamptz("access_token_expires_at"),
    refreshTokenExpiresAt: timestamptz("refresh_token_expires_at"),
    scope: text("scope"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("accounts_provider_id_account_id_unique").on(
      t.providerId,
      t.accountId,
    ),
    index("accounts_user_id_idx").on(t.userId),
  ],
);

/** Short-lived tokens, e.g. in password reset emails. */
export const verifications = pgTable(
  "verifications",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verifications_identifier_idx").on(t.identifier)],
);

export const sites = pgTable(
  "sites",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    domain: text("domain").notNull(), // hostname, e.g. app.example.com
    verificationMethod: text(
      "verification_method",
    ).$type<SiteVerificationMethod>(),
    verificationToken: text("verification_token").notNull(),
    verifiedAt: timestamptz("verified_at"), // null = unverified
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("sites_user_id_domain_unique").on(t.userId, t.domain),
    unique("sites_id_user_id_unique").on(t.id, t.userId),
    check("sites_domain_lowercase", sql`${t.domain} = lower(${t.domain})`),
    check(
      "sites_verification_method_valid",
      isOneOf(t.verificationMethod, SiteVerificationMethod.options),
    ),
  ],
);

export const journeys = pgTable(
  "journeys",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    siteId: uuid("site_id").notNull(),
    name: text("name").notNull(),
    startUrl: text("start_url").notNull(),
    goal: text("goal").notNull(),
    status: text("status").$type<JourneyStatus>().notNull().default("draft"),
    intervalMinutes: integer("interval_minutes").$type<IntervalMinutes>(),
    activeVersionId: uuid("active_version_id"),
    health: text("health").$type<JourneyHealth>().notNull().default("unknown"),
    healthChangedAt: timestamptz("health_changed_at"),
    lastRunAt: timestamptz("last_run_at"),
    lastPassingRunId: uuid("last_passing_run_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    index("journeys_user_id_created_at_idx").on(t.userId, t.createdAt),
    index("journeys_site_id_idx").on(t.siteId),
    foreignKey({
      name: "journeys_site_fk",
      columns: [t.siteId, t.userId],
      foreignColumns: [sites.id, sites.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "journeys_active_version_fk",
      columns: [t.activeVersionId, t.id],
      foreignColumns: [journeyVersions.id, journeyVersions.journeyId],
    }),
    // No "set null": the cleanup job must skip a journey's known-good run,
    // however old, and this makes sure it does.
    foreignKey({
      name: "journeys_last_passing_run_fk",
      columns: [t.lastPassingRunId, t.id],
      foreignColumns: [runs.id, runs.journeyId],
    }),
    check("journeys_status_valid", isOneOf(t.status, JourneyStatus.options)),
    check("journeys_health_valid", isOneOf(t.health, JourneyHealth.options)),
    check(
      "journeys_interval_minutes_valid",
      isOneOf(t.intervalMinutes, [...IntervalMinutes.values]),
    ),
    check(
      "journeys_runnable_has_version",
      sql`${t.status} NOT IN ('ready', 'active', 'paused') OR ${t.activeVersionId} IS NOT NULL`,
    ),
    check(
      "journeys_active_has_interval",
      sql`${t.status} <> 'active' OR ${t.intervalMinutes} IS NOT NULL`,
    ),
  ],
);

export const recordings = pgTable(
  "recordings",
  {
    id: id(), // also the BullMQ job ID
    journeyId: uuid("journey_id")
      .notNull()
      .references(() => journeys.id, { onDelete: "cascade" }),
    status: text("status").$type<RecordingStatus>().notNull().default("queued"),
    model: text("model").notNull(),
    stepCount: integer("step_count").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costMicrousd: bigint("cost_microusd", { mode: "number" })
      .notNull()
      .default(0),
    traceKey: text("trace_key"),
    failureReason: text("failure_reason"),
    startedAt: timestamptz("started_at"),
    finishedAt: timestamptz("finished_at"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("recordings_id_journey_id_unique").on(t.id, t.journeyId),
    index("recordings_journey_id_created_at_idx").on(t.journeyId, t.createdAt),
    index("recordings_unfinished_idx")
      .on(t.createdAt)
      .where(sql`${t.finishedAt} IS NULL`),
    check(
      "recordings_status_valid",
      isOneOf(t.status, RecordingStatus.options),
    ),
    check(
      "recordings_finished_at_matches_status",
      iff(
        sql`${t.status} NOT IN ('queued', 'running')`,
        sql`${t.finishedAt} IS NOT NULL`,
      ),
    ),
  ],
);

/** Rows are never updated: old runs keep pointing at exactly what they ran. */
export const journeyVersions = pgTable(
  "journey_versions",
  {
    id: id(),
    journeyId: uuid("journey_id")
      .notNull()
      .references((): AnyPgColumn => journeys.id, { onDelete: "cascade" }),
    recordingId: uuid("recording_id").notNull(),
    version: integer("version").notNull(), // 1, 2, 3… per journey
    traceFormatVersion: integer("trace_format_version").notNull(),
    compiledFormatVersion: integer("compiled_format_version").notNull(),
    // The whole compiled journey. Parse with CompiledJourney when reading:
    // the type is a promise, not a check.
    steps: jsonb("steps").$type<CompiledJourney>().notNull(),
    script: text("script").notNull(),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("journey_versions_journey_id_version_unique").on(
      t.journeyId,
      t.version,
    ),
    unique("journey_versions_id_journey_id_unique").on(t.id, t.journeyId),
    foreignKey({
      name: "journey_versions_recording_fk",
      columns: [t.recordingId, t.journeyId],
      foreignColumns: [recordings.id, recordings.journeyId],
    }).onDelete("cascade"),
    check("journey_versions_version_positive", sql`${t.version} >= 1`),
  ],
);

export const runs = pgTable(
  "runs",
  {
    id: id(),
    journeyId: uuid("journey_id")
      .notNull()
      .references((): AnyPgColumn => journeys.id, { onDelete: "cascade" }),
    journeyVersionId: uuid("journey_version_id").notNull(),
    // Creating the same job's run twice hits this instead of making two.
    jobId: text("job_id").notNull().unique(),
    trigger: text("trigger").$type<RunTrigger>().notNull(),
    status: text("status").$type<RunStatus>().notNull().default("queued"),
    journeyAttempts: integer("journey_attempts").notNull().default(1),
    failedStepIndex: integer("failed_step_index"),
    errorMessage: text("error_message"),
    runValue: text("run_value"), // what {{run.id}} was, if the journey uses it
    playwrightTraceKey: text("playwright_trace_key"),
    startedAt: timestamptz("started_at"),
    finishedAt: timestamptz("finished_at"),
    durationMs: integer("duration_ms"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("runs_id_journey_id_unique").on(t.id, t.journeyId),
    index("runs_journey_id_created_at_idx").on(t.journeyId, t.createdAt),
    // For the reconciliation sweep. Leaves out finished runs, which are nearly
    // all of them, so it stays tiny.
    index("runs_unfinished_idx")
      .on(t.createdAt)
      .where(sql`${t.finishedAt} IS NULL`),
    foreignKey({
      name: "runs_journey_version_fk",
      columns: [t.journeyVersionId, t.journeyId],
      foreignColumns: [journeyVersions.id, journeyVersions.journeyId],
    }).onDelete("cascade"),
    check("runs_trigger_valid", isOneOf(t.trigger, RunTrigger.options)),
    check("runs_status_valid", isOneOf(t.status, RunStatus.options)),
    check(
      "runs_journey_attempts_valid",
      sql`${t.journeyAttempts} BETWEEN 1 AND ${sql.raw(`${MAX_JOURNEY_ATTEMPTS}`)}`,
    ),
    check(
      "runs_finished_at_matches_status",
      iff(
        sql`${t.status} NOT IN ('queued', 'running')`,
        sql`${t.finishedAt} IS NOT NULL`,
      ),
    ),
    check(
      "runs_failed_step_matches_status",
      iff(sql`${t.status} = 'failed'`, sql`${t.failedStepIndex} IS NOT NULL`),
    ),
  ],
);

export const runSteps = pgTable(
  "run_steps",
  {
    id: id(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    stepIndex: integer("step_index").notNull(),
    status: text("status").$type<RunStepStatus>().notNull(),
    errorMessage: text("error_message"),
    durationMs: integer("duration_ms").notNull(),
    screenshotKey: text("screenshot_key"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("run_steps_run_id_attempt_step_index_unique").on(
      t.runId,
      t.attempt,
      t.stepIndex,
    ),
    check("run_steps_status_valid", isOneOf(t.status, RunStepStatus.options)),
    check(
      "run_steps_attempt_valid",
      sql`${t.attempt} BETWEEN 1 AND ${sql.raw(`${MAX_JOURNEY_ATTEMPTS}`)}`,
    ),
    check("run_steps_step_index_valid", sql`${t.stepIndex} >= 0`),
  ],
);
