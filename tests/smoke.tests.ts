import { describe, expect, test } from "vitest";
import { aiProtocolVersion, ConditionsParser } from "survey-core";

// The server runs on the survey-core of the protocol client (stage 1): its parser checks the expressions a model
// proposes, its guide is where expression-syntax.md comes from.
describe("survey-core", () => {
  test("is the build with the AI protocol client", () => {
    expect(aiProtocolVersion).toBe("1.0");
    expect(new ConditionsParser().parseExpression("{age} >= 18")).toBeTruthy();
  });
});
