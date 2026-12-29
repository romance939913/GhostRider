import { describe, expect, it } from "vitest";
import { fillRunId, newRunId, usesRunId } from "./run-id.js";

describe("newRunId", () => {
  it("is short, plain and new every time", () => {
    const ids = new Set(Array.from({ length: 100 }, newRunId));
    expect(ids.size).toBe(100);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{10}$/);
  });
});

describe("fillRunId", () => {
  it("fills in every {{run.id}}, anywhere in an action", () => {
    const action = {
      type: "assert",
      assertion: {
        kind: "fieldValue",
        target: { role: "textbox", name: "Email {{run.id}}", nth: 1 },
        value: "ghost+{{run.id}}@a.test / {{run.id}}",
      },
    };
    expect(usesRunId(action)).toBe(true);
    expect(fillRunId(action, "abc123")).toEqual({
      type: "assert",
      assertion: {
        kind: "fieldValue",
        target: { role: "textbox", name: "Email abc123", nth: 1 },
        value: "ghost+abc123@a.test / abc123",
      },
    });
    // The action itself keeps the placeholder.
    expect(action.assertion.value).toContain("{{run.id}}");
  });

  it("leaves other placeholders alone", () => {
    expect(usesRunId({ text: "{{secrets.password}}" })).toBe(false);
    expect(fillRunId({ text: "{{secrets.password}}" }, "x")).toEqual({
      text: "{{secrets.password}}",
    });
  });
});
