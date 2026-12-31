import type { Db } from "@ghostrider/db";
import {
  CreateJourney,
  type ImportedRecording,
  type JourneyDetail,
  type JourneyList,
  Trace,
  UpdateJourney,
} from "@ghostrider/shared";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { currentUser } from "../auth/require-user.js";
import { notFound, parseBody } from "../errors.js";
import {
  archiveJourney,
  createJourney,
  getJourney,
  importRecording,
  listJourneys,
  updateJourney,
} from "./store.js";

/** Traces quote every page the agent saw, so they get big. */
const TRACE_LIMIT_BYTES = 5 * 1024 * 1024;

type ById = { Params: { id: string } };

/** Something that isn't an id can't be a journey's: 404, not a database error. */
function journeyId({ id }: ById["Params"]): string {
  if (!z.uuid().safeParse(id).success) throw notFound("Journey");
  return id;
}

export const journeyRoutes: FastifyPluginAsync<{ db: Db }> = async (
  app,
  { db },
) => {
  app.get("/api/journeys", async (request): Promise<JourneyList> => {
    return { journeys: await listJourneys(db, currentUser(request).id) };
  });

  app.post("/api/journeys", async (request, reply): Promise<JourneyDetail> => {
    const values = parseBody(CreateJourney, request.body);
    const journey = await createJourney(db, currentUser(request).id, values);
    reply.code(201);
    return journey;
  });

  app.get<ById>(
    "/api/journeys/:id",
    async (request): Promise<JourneyDetail> =>
      getJourney(db, currentUser(request).id, journeyId(request.params)),
  );

  app.patch<ById>(
    "/api/journeys/:id",
    async (request): Promise<JourneyDetail> => {
      const id = journeyId(request.params);
      const changes = parseBody(UpdateJourney, request.body);
      return updateJourney(db, currentUser(request).id, id, changes);
    },
  );

  app.post<ById>("/api/journeys/:id/archive", async (request, reply) => {
    const id = journeyId(request.params);
    await archiveJourney(db, currentUser(request).id, id);
    return reply.code(204).send();
  });

  app.post<ById>(
    "/api/journeys/:id/recordings/import",
    { bodyLimit: TRACE_LIMIT_BYTES },
    async (request, reply): Promise<ImportedRecording> => {
      const id = journeyId(request.params);
      const trace = parseBody(Trace, request.body);
      const userId = currentUser(request).id;
      const imported = await importRecording(db, userId, id, trace);
      reply.code(201);
      return imported;
    },
  );
};
