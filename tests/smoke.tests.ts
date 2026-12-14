import { describe, expect, test } from "vitest";
import { ConditionsParser } from "survey-core";
import { aiProtocolVersion } from "survey-core/ai";

// The server runs on the survey-core of the AI protocol (survey-core/ai): its step core checks the expressions a
// model proposes with this parser.
describe("survey-core", () => {
  test("is the build with survey-core/ai", () => {
    expect(aiProtocolVersion).toBe("1.0");
    expect(new ConditionsParser().parseExpression("{age} >= 18")).toBeTruthy();
  });
});
