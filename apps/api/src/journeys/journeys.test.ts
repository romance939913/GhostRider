import { readFileSync } from "node:fs";
import { eq, journeys, journeyVersions, recordings } from "@ghostrider/db";
import {
  ApiError,
  ImportedRecording,
  Journey,
  JourneyDetail,
  JourneyList,
  newRunId,
  Trace,
} from "@ghostrider/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createTestApp,
  sessionCookie,
  type TestApp,
  WEB_URL,
} from "../testing.js";

/** A recording of logging in to saucedemo.com. */
const trace = Trace.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../packages/shared/src/fixtures/saucedemo-login.trace.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);
const LOGIN = { name: "Login", startUrl: trace.startUrl, goal: trace.goal };
const NO_SUCH_ID = "01a2c7e3-f579-7bf4-8ae0-83179f355762";

let test: TestApp;
let ada: Client;

beforeAll(async () => {
  test = await createTestApp();
});

afterAll(async () => {
  await test?.close();
});

// A new user each time, so tests don't see each other's journeys.
beforeEach(async () => {
  ada = await newUser();
});

type Method = "GET" | "POST" | "PATCH";
type Client = Awaited<ReturnType<typeof newUser>>;

/** Signs up a user and returns a way to send requests as them. */
async function newUser() {
  const signedUp = await test.app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { origin: WEB_URL },
    payload: {
      name: "Ada",
      email: `${newRunId()}@example.com`,
      password: "correct horse battery",
    },
  });
  const cookie = sessionCookie(signedUp).header;
  const send = (method: Method, url: string, payload?: object) =>
    test.app.inject({
      method,
      url,
      headers: { cookie },
      ...(payload && { payload }),
    });

  return {
    send,
    async create(values: object = {}) {
      const response = await send("POST", "/api/journeys", {
        ...LOGIN,
        ...values,
      });
      expect(response.statusCode, response.body).toBe(201);
      return JourneyDetail.parse(response.json());
    },
    async get(id: string) {
      const response = await send("GET", `/api/journeys/${id}`);
      expect(response.statusCode, response.body).toBe(200);
      return JourneyDetail.parse(response.json());
    },
    async list() {
      const response = await send("GET", "/api/journeys");
      return JourneyList.parse(response.json()).journeys;
    },
    importTrace: (id: string, body: object = trace) =>
      send("POST", `/api/journeys/${id}/recordings/import`, body),
  };
}

const codeOf = (response: { json(): unknown }) =>
  ApiError.parse(response.json()).code;

describe("creating a journey", () => {
  it("starts it as a draft on an unverified site", async () => {
    const journey = await ada.create({ intervalMinutes: 15 });
    expect(journey).toMatchObject({
      ...LOGIN,
      status: "draft",
      health: "unknown",
      intervalMinutes: 15,
      site: { domain: "www.saucedemo.com", verified: false },
      activeVersion: null,
    });
    expect(await ada.get(journey.id)).toEqual(journey);
  });

  it("puts journeys on the same domain on one site", async () => {
    const [login, cart, other] = [
      await ada.create(),
      await ada.create({ startUrl: "https://WWW.saucedemo.com/cart.html" }),
      await ada.create({ startUrl: "https://example.com" }),
    ];
    expect(cart.site).toEqual(login.site);
    expect(other.site.id).not.toBe(login.site.id);
  });

  it.each([
    ["no name", { name: "  " }],
    ["a URL that isn't a web page", { startUrl: "file:///etc/passwd" }],
    ["a password in the URL", { startUrl: "https://ada:pw@example.com" }],
    ["an interval that isn't offered", { intervalMinutes: 1 }],
    ["a field users can't set", { status: "active" }],
  ])("rejects %s", async (_what, values) => {
    const response = await ada.send("POST", "/api/journeys", {
      ...LOGIN,
      ...values,
    });
    expect(response.statusCode).toBe(400);
    expect(codeOf(response)).toBe("INVALID_REQUEST");
  });
});

describe("listing journeys", () => {
  it("returns the newest first, without archived ones", async () => {
    const first = await ada.create({ name: "First" });
    const second = await ada.create({ name: "Second" });
    const gone = await ada.create({ name: "Gone" });
    await ada.send("POST", `/api/journeys/${gone.id}/archive`);

    const listed = await ada.list();
    expect(listed.map(({ id }) => id)).toEqual([second.id, first.id]);
    expect(listed[1]).toEqual(Journey.parse(first));
  });
});

describe("changing a journey", () => {
  const patch = (id: string, changes: object) =>
    ada.send("PATCH", `/api/journeys/${id}`, changes);

  it("changes only what was sent", async () => {
    const { id } = await ada.create({ intervalMinutes: 15 });
    const response = await patch(id, { name: "Sign in" });
    expect(response.statusCode).toBe(200);
    expect(await ada.get(id)).toMatchObject({
      name: "Sign in",
      goal: LOGIN.goal,
      intervalMinutes: 15,
    });
    await patch(id, { intervalMinutes: null });
    expect((await ada.get(id)).intervalMinutes).toBeNull();
  });

  it("moves a draft to another site along with its start URL", async () => {
    const { id } = await ada.create();
    await patch(id, { startUrl: "https://example.com/login" });
    expect((await ada.get(id)).site.domain).toBe("example.com");
  });

  it("keeps the goal and start URL of a recorded one", async () => {
    const { id } = await ada.create();
    await ada.importTrace(id);
    const response = await patch(id, { goal: "Something else" });
    expect(response.statusCode).toBe(409);
    expect(codeOf(response)).toBe("ALREADY_RECORDED");
    // Sending the same ones back, as a form would, is fine.
    expect((await patch(id, { ...LOGIN, name: "New" })).statusCode).toBe(200);
  });

  it("rejects changes to an archived one", async () => {
    const { id } = await ada.create();
    await ada.send("POST", `/api/journeys/${id}/archive`);
    expect(codeOf(await patch(id, { name: "Back" }))).toBe("ARCHIVED");
  });

  it("rejects an empty change", async () => {
    const { id } = await ada.create();
    expect((await patch(id, {})).statusCode).toBe(400);
  });
});

describe("importing a recording", () => {
  it("compiles it into the version that runs", async () => {
    const { id } = await ada.create();
    const response = await ada.importTrace(id);
    expect(response.statusCode, response.body).toBe(201);

    const { journey, recording } = ImportedRecording.parse(response.json());
    expect(recording.status).toBe("succeeded");
    expect(journey.status).toBe("ready");
    expect(journey.activeVersion?.version).toBe(1);
    expect(journey.activeVersion?.requiredSecrets).toEqual(["password"]);
    expect(journey.activeVersion?.steps[0]?.intent).toBe(
      `Open ${trace.startUrl}`,
    );
    expect(journey.activeVersion?.script).toContain("@playwright/test");
    expect(await ada.get(id)).toEqual(journey);

    const [row] = await test.db
      .select()
      .from(recordings)
      .where(eq(recordings.id, recording.id));
    expect(row).toMatchObject({
      model: "fixture/hand-written",
      stepCount: trace.steps.length,
      inputTokens: trace.totals.inputTokens,
    });
  });

  it("numbers versions one by one, even when imports race", async () => {
    const { id } = await ada.create();
    const responses = await Promise.all(
      [1, 2, 3, 4].map(() => ada.importTrace(id)),
    );
    expect(responses.map((r) => r.statusCode)).toEqual([201, 201, 201, 201]);

    const versions = await test.db
      .select()
      .from(journeyVersions)
      .where(eq(journeyVersions.journeyId, id));
    expect(versions.map((v) => v.version).sort()).toEqual([1, 2, 3, 4]);
    expect((await ada.get(id)).activeVersion?.version).toBe(4);
  });

  it("leaves a paused journey paused", async () => {
    const { id } = await ada.create();
    await ada.importTrace(id);
    await test.db
      .update(journeys)
      .set({ status: "paused" })
      .where(eq(journeys.id, id));
    await ada.importTrace(id);
    expect(await ada.get(id)).toMatchObject({
      status: "paused",
      activeVersion: { version: 2 },
    });
  });

  it("rejects one made for another goal", async () => {
    const { id } = await ada.create({ goal: "Buy a backpack" });
    const response = await ada.importTrace(id);
    expect(response.statusCode).toBe(422);
    expect(codeOf(response)).toBe("RECORDING_MISMATCH");
    expect((await ada.get(id)).status).toBe("draft");
  });

  it("rejects one that didn't succeed", async () => {
    const { id } = await ada.create();
    const failed = { ...trace, outcome: { status: "failed", summary: "No" } };
    const response = await ada.importTrace(id, failed);
    expect(response.statusCode).toBe(422);
    expect(codeOf(response)).toBe("TRACE_NOT_SUCCEEDED");
  });

  it("rejects something that isn't a trace", async () => {
    const { id } = await ada.create();
    const response = await ada.importTrace(id, { hello: "world" });
    expect(response.statusCode).toBe(400);
  });
});

describe("ownership", () => {
  it("hides a journey from everyone else", async () => {
    const { id } = await ada.create();
    const eve = await newUser();
    const url = `/api/journeys/${id}`;

    const attempts = [
      await eve.send("GET", url),
      await eve.send("PATCH", url, { name: "Mine now" }),
      await eve.send("POST", `${url}/archive`),
      await eve.importTrace(id),
    ];
    const missing = await eve.send("GET", `/api/journeys/${NO_SUCH_ID}`);
    for (const response of attempts) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(missing.json());
    }
    expect(await eve.list()).toEqual([]);
    expect(await ada.get(id)).toMatchObject({ name: "Login", status: "draft" });
  });

  it("needs a signed-in user", async () => {
    const response = await test.app.inject({ url: "/api/journeys" });
    expect(response.statusCode).toBe(401);
  });
});

describe("errors", () => {
  it("answers 404 for an id that isn't one", async () => {
    const response = await ada.send("GET", "/api/journeys/nope");
    expect(response.statusCode).toBe(404);
    expect(codeOf(response)).toBe("NOT_FOUND");
  });

  it("have the same shape when they come from Fastify", async () => {
    expect(codeOf(await ada.send("GET", "/api/nope"))).toBe("NOT_FOUND");
    const response = await test.app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { "content-type": "application/json" },
      payload: "{oops",
    });
    expect(response.statusCode).toBe(400);
    expect(ApiError.safeParse(response.json()).success).toBe(true);
  });
});
