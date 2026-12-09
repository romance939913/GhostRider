import { describe, expect, it } from "vitest";
import { parseSecretFlags, secretNamesIn } from "./secrets.js";

describe("secretNamesIn", () => {
  it("finds every placeholder", () => {
    expect(secretNamesIn("{{secrets.user}}:{{secrets.pass}}")).toEqual([
      "user",
      "pass",
    ]);
    expect(secretNamesIn("plain {{run.id}}")).toEqual([]);
  });
});

describe("parseSecretFlags", () => {
  it("splits on the first = only", () => {
    expect(parseSecretFlags(["a=1", "token=x=y="])).toEqual({
      a: "1",
      token: "x=y=",
    });
  });

  it("rejects a malformed flag without repeating it", () => {
    expect(() => parseSecretFlags(["hunter2"])).toThrow(/name=value/);
    expect(() => parseSecretFlags(["hunter2"])).not.toThrow(/hunter2/);
  });
});
