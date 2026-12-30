CREATE TABLE "journey_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"journey_id" uuid NOT NULL,
	"recording_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"trace_format_version" integer NOT NULL,
	"compiled_format_version" integer NOT NULL,
	"steps" jsonb NOT NULL,
	"script" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journey_versions_journey_id_version_unique" UNIQUE("journey_id","version"),
	CONSTRAINT "journey_versions_id_journey_id_unique" UNIQUE("id","journey_id"),
	CONSTRAINT "journey_versions_version_positive" CHECK ("journey_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "journeys" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"site_id" uuid NOT NULL,
	"name" text NOT NULL,
	"start_url" text NOT NULL,
	"goal" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"interval_minutes" integer,
	"active_version_id" uuid,
	"health" text DEFAULT 'unknown' NOT NULL,
	"health_changed_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_passing_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journeys_status_valid" CHECK ("journeys"."status" IN ('draft', 'recording', 'ready', 'active', 'paused', 'archived')),
	CONSTRAINT "journeys_health_valid" CHECK ("journeys"."health" IN ('unknown', 'passing', 'failing')),
	CONSTRAINT "journeys_interval_minutes_valid" CHECK ("journeys"."interval_minutes" IN (5, 15, 60)),
	CONSTRAINT "journeys_runnable_has_version" CHECK ("journeys"."status" NOT IN ('ready', 'active', 'paused') OR "journeys"."active_version_id" IS NOT NULL),
	CONSTRAINT "journeys_active_has_interval" CHECK ("journeys"."status" <> 'active' OR "journeys"."interval_minutes" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "recordings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"journey_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"model" text NOT NULL,
	"step_count" integer DEFAULT 0 NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cost_microusd" bigint DEFAULT 0 NOT NULL,
	"trace_key" text,
	"failure_reason" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recordings_id_journey_id_unique" UNIQUE("id","journey_id"),
	CONSTRAINT "recordings_status_valid" CHECK ("recordings"."status" IN ('queued', 'running', 'succeeded', 'failed', 'step_limit', 'budget_exceeded', 'error')),
	CONSTRAINT "recordings_finished_at_matches_status" CHECK (("recordings"."status" NOT IN ('queued', 'running')) = ("recordings"."finished_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "run_steps" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"run_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"step_index" integer NOT NULL,
	"status" text NOT NULL,
	"error_message" text,
	"duration_ms" integer NOT NULL,
	"screenshot_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_steps_run_id_attempt_step_index_unique" UNIQUE("run_id","attempt","step_index"),
	CONSTRAINT "run_steps_status_valid" CHECK ("run_steps"."status" IN ('passed', 'failed', 'skipped')),
	CONSTRAINT "run_steps_attempt_valid" CHECK ("run_steps"."attempt" BETWEEN 1 AND 2),
	CONSTRAINT "run_steps_step_index_valid" CHECK ("run_steps"."step_index" >= 0)
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"journey_id" uuid NOT NULL,
	"journey_version_id" uuid NOT NULL,
	"job_id" text NOT NULL,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"journey_attempts" integer DEFAULT 1 NOT NULL,
	"failed_step_index" integer,
	"error_message" text,
	"run_value" text,
	"playwright_trace_key" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runs_job_id_unique" UNIQUE("job_id"),
	CONSTRAINT "runs_id_journey_id_unique" UNIQUE("id","journey_id"),
	CONSTRAINT "runs_trigger_valid" CHECK ("runs"."trigger" IN ('schedule', 'manual')),
	CONSTRAINT "runs_status_valid" CHECK ("runs"."status" IN ('queued', 'running', 'passed', 'failed', 'errored')),
	CONSTRAINT "runs_journey_attempts_valid" CHECK ("runs"."journey_attempts" BETWEEN 1 AND 2),
	CONSTRAINT "runs_finished_at_matches_status" CHECK (("runs"."status" NOT IN ('queued', 'running')) = ("runs"."finished_at" IS NOT NULL)),
	CONSTRAINT "runs_failed_step_matches_status" CHECK (("runs"."status" = 'failed') = ("runs"."failed_step_index" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "sites" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"verification_method" text,
	"verification_token" text NOT NULL,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sites_user_id_domain_unique" UNIQUE("user_id","domain"),
	CONSTRAINT "sites_id_user_id_unique" UNIQUE("id","user_id"),
	CONSTRAINT "sites_domain_lowercase" CHECK ("sites"."domain" = lower("sites"."domain")),
	CONSTRAINT "sites_verification_method_valid" CHECK ("sites"."verification_method" IN ('dns_txt', 'meta_tag'))
);
--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_email_unique";--> statement-breakpoint
ALTER TABLE "journey_versions" ADD CONSTRAINT "journey_versions_journey_id_journeys_id_fk" FOREIGN KEY ("journey_id") REFERENCES "public"."journeys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journey_versions" ADD CONSTRAINT "journey_versions_recording_fk" FOREIGN KEY ("recording_id","journey_id") REFERENCES "public"."recordings"("id","journey_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journeys" ADD CONSTRAINT "journeys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journeys" ADD CONSTRAINT "journeys_site_fk" FOREIGN KEY ("site_id","user_id") REFERENCES "public"."sites"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journeys" ADD CONSTRAINT "journeys_active_version_fk" FOREIGN KEY ("active_version_id","id") REFERENCES "public"."journey_versions"("id","journey_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journeys" ADD CONSTRAINT "journeys_last_passing_run_fk" FOREIGN KEY ("last_passing_run_id","id") REFERENCES "public"."runs"("id","journey_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recordings" ADD CONSTRAINT "recordings_journey_id_journeys_id_fk" FOREIGN KEY ("journey_id") REFERENCES "public"."journeys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_steps" ADD CONSTRAINT "run_steps_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_journey_id_journeys_id_fk" FOREIGN KEY ("journey_id") REFERENCES "public"."journeys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_journey_version_fk" FOREIGN KEY ("journey_version_id","journey_id") REFERENCES "public"."journey_versions"("id","journey_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "journeys_user_id_created_at_idx" ON "journeys" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "journeys_site_id_idx" ON "journeys" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "recordings_journey_id_created_at_idx" ON "recordings" USING btree ("journey_id","created_at");--> statement-breakpoint
CREATE INDEX "recordings_unfinished_idx" ON "recordings" USING btree ("created_at") WHERE "recordings"."finished_at" IS NULL;--> statement-breakpoint
CREATE INDEX "runs_journey_id_created_at_idx" ON "runs" USING btree ("journey_id","created_at");--> statement-breakpoint
CREATE INDEX "runs_unfinished_idx" ON "runs" USING btree ("created_at") WHERE "runs"."finished_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_unique" ON "users" USING btree (lower("email"));