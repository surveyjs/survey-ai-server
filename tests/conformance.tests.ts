// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AIStepClient, settings, SurveyModel } from "survey-core";
import { SurveyCreatorModel } from "survey-creator-core";
import { AIProtocolEngine, CreatorAIPlugin, openAIChat } from "survey-creator-core/ai";
import { createAIHandler } from "../src/handler.js";
import { createMockProvider } from "../src/providers/mock.js";

// The real client stacks - a Filter Control of survey-core and Survey Creator's AI plugin - against the handler with
// the mock model, in one process: the wire carries exactly what an application sends and gets.
const serviceUrl = "http://ai.local/api/ai";
const handler = createAIHandler({ provider: createMockProvider(), signingKey: "conformance-key" });
let bodies: Array<any> = [];
// jsdom's AbortSignal is not Node's: the request is rebuilt without it (cancelling is not under test here)
const toHandler = async (url: string, init: any): Promise<Response> => {
  bodies.push(JSON.parse(init.body));
  return handler(new Request(url, { method: init.method, headers: init.headers, body: init.body }));
};
const fields = [
  { name: "name" },
  { name: "country", fieldType: "dropdown", choices: [{ value: "de", text: "Germany" }, { value: "fr", text: "France" }] },
  { name: "age", fieldType: "text", inputType: "number" },
];
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function askFilter(survey: SurveyModel, text: string): Promise<any> {
  const q: any = survey.getQuestionByName("f1");
  return new Promise(resolve => q.createAIRequest().generate(text, resolve));
}
const noPromptText = () => {
  const wire = JSON.stringify(bodies);
  ["Safety rules", "## Filter expressions", "Expression syntax"].forEach(t => expect(wire, t).not.toContain(t));
};

beforeEach(() => { bodies = []; settings.ai.serviceUrl = serviceUrl; vi.stubGlobal("fetch", toHandler); });
afterEach(() => { settings.ai.serviceUrl = ""; vi.unstubAllGlobals(); });

describe("a Filter Control (survey-core) against the handler", () => {
  test("a description becomes the control's conditions in one step", async () => {
    const res = await askFilter(new SurveyModel({ elements: [{ type: "filter", name: "f1", fields }] }), "age above 18");
    expect(res).toMatchObject({ status: "answer", conditions: [{ field: "age", operator: "greater", value: 18 }] });
    expect([bodies.length, bodies[0].contextType, bodies[0].client.name]).toEqual([1, "filter", "survey-core"]);
    noPromptText();
  });
  test("a proposal that fails the control's check is fixed in the next step; the signed turn is accepted", async () => {
    const res = await askFilter(new SurveyModel({ elements: [{ type: "filter", name: "f1", fields }] }), "from Germany demo retry");
    expect(res).toMatchObject({ status: "answer", conditions: [{ field: "country", operator: "equal", value: "de" }] });
    expect(bodies.length).toBe(2);
    expect(bodies[1].messages.map((m: any) => m.role)).toEqual(["user", "assistant", "tool"]);
  });
  test("a control bound to a matrix: the list reaches the server and the answer filters its records", async () => {
    const survey = new SurveyModel({ elements: [
      { type: "matrixdynamic", name: "m", columns: [
        { name: "country", cellType: "dropdown", choices: [{ value: "de", text: "Germany" }, { value: "fr", text: "France" }] },
        { name: "price", cellType: "text", inputType: "number" }] },
      { type: "filter", name: "f1", targetQuestion: "m" }] });
    const res = await askFilter(survey, "from Germany");
    expect(bodies[0].messages[0].context.list.type).toBe("matrixdynamic");
    expect(res).toMatchObject({ status: "answer", conditions: [{ field: "country", operator: "equal", value: "de" }] });
  });
});

describe("Survey Creator's AI plugin against the handler", () => {
  function creatorWith(json: any): SurveyCreatorModel {
    const creator = new SurveyCreatorModel({});
    new CreatorAIPlugin(creator, { serviceUrl });
    creator.JSON = json;
    return creator;
  }
  const engine = (creator: SurveyCreatorModel) => new AIProtocolEngine(creator, new AIStepClient(serviceUrl, toHandler));
  async function run(model: any, text: string): Promise<void> {
    model.send(text);
    for (let i = 0; i < 400 && (model.state === "sending" || model.state === "streaming"); i++) await wait(25);
  }
  test("an expression: the mock's set_property arrives as the chat's proposal", async () => {
    const creator = creatorWith({ elements: [{ type: "text", name: "age", inputType: "number" }, { type: "comment", name: "comments" }] });
    const obj: any = creator.survey.getQuestionByName("comments");
    const model: any = openAIChat(creator, { obj, propertyName: "visibleIf", writeValue: (v: string) => { obj.visibleIf = v; } }, engine(creator));
    await run(model, "show when the respondent is 18 or older");
    expect(model.state).toBe("proposal");
    expect(model.messages[model.messages.length - 1].proposal.value).toBe("{age} >= 18");
    expect([bodies[0].contextType, bodies[0].client.name]).toEqual(["expression", "survey-creator"]);
    noPromptText();
  });
  test("a Filter Control preset's expression: the filter context and the same proposal", async () => {
    const creator = creatorWith({ elements: [{ type: "filter", name: "f1", fields, presets: [{ name: "p1", expression: "" }] }] });
    const preset: any = (creator.survey.getQuestionByName("f1") as any).presets[0];
    const model: any = openAIChat(creator, { obj: preset, propertyName: "expression", writeValue: (v: string) => { preset.expression = v; } }, engine(creator));
    await run(model, "age above 18");
    expect(bodies[0].contextType).toBe("filter");
    expect(model.state).toBe("proposal");
    expect(model.messages[model.messages.length - 1].proposal.value).toBe("{age} > 18");
  });
});

describe("a Filter Control's question (final review)", () => {
  test("the respondent sees the candidate fields in the question's text", async () => {
    const res = await askFilter(new SurveyModel({ elements: [{ type: "filter", name: "f1", fields }] }), "the good ones");
    expect(res.status).toBe("empty");
    ["name", "country", "age"].forEach(t => expect(res.explanation.toLowerCase(), t).toContain(t));
  });
});
