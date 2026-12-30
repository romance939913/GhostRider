import { z } from "zod";
import {
  IntervalMinutes,
  JourneyHealth,
  JourneyStatus,
  RecordingStatus,
} from "./journey.js";

/** What an error response from the API looks like. Auth routes match it too. */
export const ApiError = z.object({
  /** For code to check, e.g. "UNAUTHORIZED". */
  code: z.string(),
  /** For people. */
  message: z.string(),
});
export type ApiError = z.infer<typeof ApiError>;

/** GET /api/me: who is signed in. */
export const CurrentUser = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
});
export type CurrentUser = z.infer<typeof CurrentUser>;

/** A page a journey can start on, in one spelling (https://x.com/). */
const StartUrl = z
  .url({ protocol: /^https?$/, normalize: true })
  .max(2000)
  .refine((url) => new URL(url).username === "", {
    message: "Leave usernames and passwords out of the URL",
  });
const JourneyName = z.string().trim().min(1).max(100);
const Goal = z.string().trim().min(1).max(2000);

/** POST /api/journeys */
export const CreateJourney = z.strictObject({
  name: JourneyName,
  startUrl: StartUrl,
  goal: Goal,
  /** null: only runs by hand. */
  intervalMinutes: IntervalMinutes.nullable().default(null),
});
export type CreateJourney = z.infer<typeof CreateJourney>;

/**
 * PATCH /api/journeys/:id. The start URL and goal can only change while the
 * journey is a draft: after that, its recording was made for the old ones.
 */
export const UpdateJourney = z
  .strictObject({
    name: JourneyName,
    startUrl: StartUrl,
    goal: Goal,
    intervalMinutes: IntervalMinutes.nullable(),
  })
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, {
    message: "Nothing to change",
  });
export type UpdateJourney = z.infer<typeof UpdateJourney>;

export const Journey = z.object({
  id: z.uuid(),
  name: z.string(),
  startUrl: z.string(),
  goal: z.string(),
  status: JourneyStatus,
  intervalMinutes: IntervalMinutes.nullable(),
  health: JourneyHealth,
  lastRunAt: z.iso.datetime().nullable(),
  site: z.object({
    id: z.uuid(),
    domain: z.string(),
    /** Only journeys on verified sites can run on a schedule. */
    verified: z.boolean(),
  }),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Journey = z.infer<typeof Journey>;

/** GET /api/journeys: newest first, without archived ones. */
export const JourneyList = z.object({ journeys: z.array(Journey) });
export type JourneyList = z.infer<typeof JourneyList>;

export const JourneyVersion = z.object({
  id: z.uuid(),
  version: z.int().min(1),
  /** Names of the secrets a run needs, never their values. */
  requiredSecrets: z.array(z.string()),
  steps: z.array(z.object({ index: z.int(), intent: z.string() })),
  /** The same steps as a Playwright test, for people to read. */
  script: z.string(),
  createdAt: z.iso.datetime(),
});
export type JourneyVersion = z.infer<typeof JourneyVersion>;

/** GET /api/journeys/:id */
export const JourneyDetail = Journey.extend({
  /** What a run would execute; null until there's a recording. */
  activeVersion: JourneyVersion.nullable(),
});
export type JourneyDetail = z.infer<typeof JourneyDetail>;

/** POST /api/journeys/:id/recordings/import, whose body is a trace. */
export const ImportedRecording = z.object({
  recording: z.object({ id: z.uuid(), status: RecordingStatus }),
  journey: JourneyDetail,
  /** Things to look at before relying on the journey. */
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
});
export type ImportedRecording = z.infer<typeof ImportedRecording>;
