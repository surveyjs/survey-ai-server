// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SurveyModel } from "survey-core";
import { AIStepClient, SurveyAIPlugin } from "survey-core/ai";
import { SurveyCreatorModel } from "survey-creator-core";
import { AIChatModel, AIProtocolEngine, CreatorAIPlugin, openAIChat } from "survey-creator-core/ai";
import { createAIHandler, type AIHandlerOptions } from "../src/handler.js";
import { createMockProvider } from "../src/providers/mock.js";
import { allPrompts } from "./helpers.js";

// The real client stacks - a form's Filter Control with SurveyAIPlugin, Survey Creator's AI plugin and the Filter
// Control of its Preview - against the handler with the mock model, in one process: the wire carries exactly what an
// application sends and gets.
const serviceUrl = "http://ai.local/api/ai";
let bodies: Array<any> = [];
// the handler behind a fetch; jsdom's AbortSignal is not Node's: the request is rebuilt without it (cancelling is not under test here)
function fetchTo(options: Partial<AIHandlerOptions> = {}): (url: string, init: any) => Promise<Response> {
  const handler = createAIHandler({ prompts: allPrompts, provider: createMockProvider(), signingKey: "conformance-key", ...options });
  return async (url: string, init: any): Promise<Response> => {
    bodies.push(JSON.parse(init.body));
    return handler(new Request(url, { method: init.method, headers: init.headers, body: init.body }));
  };
}
const toHandler = fetchTo();
const fields = [
  { name: "name" },
  { name: "country", fieldType: "dropdown", choices: [{ value: "de", text: "Germany" }, { value: "fr", text: "France" }] },
  { name: "age", fieldType: "text", inputType: "number" },
];
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
// a form whose Filter Controls ask the AI server
function formWith(json: any): SurveyModel {
  const survey = new SurveyModel(json);
  new SurveyAIPlugin(survey, { serviceUrl });
  return survey;
}
function askFilter(survey: SurveyModel, text: string): Promise<any> {
  const q: any = survey.getQuestionByName("f1");
  return new Promise(resolve => q.createAIRequest().generate(text, resolve));
}
const noPromptText = () => {
  const wire = JSON.stringify(bodies);
  ["Safety rules", "## Filter expressions", "Expression syntax"].forEach(t => expect(wire, t).not.toContain(t));
};

beforeEach(() => { bodies = []; vi.stubGlobal("fetch", toHandler); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("a Filter Control (SurveyAIPlugin) against the handler", () => {
  test("a description becomes the control's conditions in one step", async () => {
    const res = await askFilter(formWith({ elements: [{ type: "filter", name: "f1", fields }] }), "age above 18");
    expect(res).toMatchObject({ status: "answer", conditions: [{ field: "age", operator: "greater", value: 18 }] });
    expect([bodies.length, bodies[0].contextType, bodies[0].client.name]).toEqual([1, "filter", "survey-core"]);
    noPromptText();
  });
  test("a proposal that fails the control's check is fixed in the next step; the signed turn is accepted", async () => {
    const res = await askFilter(formWith({ elements: [{ type: "filter", name: "f1", fields }] }), "from Germany demo retry");
    expect(res).toMatchObject({ status: "answer", conditions: [{ field: "country", operator: "equal", value: "de" }] });
    expect(bodies.length).toBe(2);
    expect(bodies[1].messages.map((m: any) => m.role)).toEqual(["user", "assistant", "tool"]);
  });
  test("a control bound to a matrix: the list reaches the server and the answer filters its records", async () => {
    const survey = formWith({ elements: [
      { type: "matrixdynamic", name: "m", columns: [
        { name: "country", cellType: "dropdown", choices: [{ value: "de", text: "Germany" }, { value: "fr", text: "France" }] },
        { name: "price", cellType: "text", inputType: "number" }] },
      { type: "filter", name: "f1", targetQuestion: "m" }] });
    const res = await askFilter(survey, "from Germany");
    expect(bodies[0].messages[0].context.list.type).toBe("matrixdynamic");
    expect(res).toMatchObject({ status: "answer", conditions: [{ field: "country", operator: "equal", value: "de" }] });
  });
  test("the respondent sees the candidate fields in the question's text", async () => {
    const res = await askFilter(formWith({ elements: [{ type: "filter", name: "f1", fields }] }), "the good ones");
    expect(res.status).toBe("empty");
    ["name", "country", "age"].forEach(t => expect(res.explanation.toLowerCase(), t).toContain(t));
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
  test("the survey assistant: the context is a summary; the mock reads the page, loads the skill that brings add_elements, then adds", async () => {
    const creator = creatorWith({ pages: [{ name: "about", elements: [{ type: "text", name: "age", inputType: "number" }, { type: "comment", name: "comments" }] }] });
    // the tools of each model call
    const offered: Array<Array<string>> = [];
    const mock = createMockProvider();
    const recording = fetchTo({ provider: async (input) => { offered.push(input.tools.map(t => t.name)); return mock(input); } });
    const model: any = new AIChatModel(creator, undefined, new AIProtocolEngine(creator, new AIStepClient(serviceUrl, recording)), "survey");
    model.send("add an e-mail question after age");
    for (let i = 0; i < 400 && model.isBusy; i++) await wait(25);
    expect(creator.survey.getPageByName("about").elements.map((e: any) => e.name)).toEqual(["age", "email", "comments"]);
    expect([bodies.length, bodies[0].contextType, bodies[0].messages[0].context.survey.json]).toEqual([2, "survey", undefined]);
    expect(bodies[0].messages[0].context.survey.pages).toEqual([{ name: "about", questions: 2 }]);
    // step 1 reads; step 2 gets the pages, loads "add" on the server and is offered add_elements in its next call
    const reads = bodies[1].messages.filter((m: any) => m.role === "tool").map((m: any) => m.result.data.name);
    expect(reads).toEqual([undefined, "about"]);
    expect([offered.length, offered[0].includes("add_elements"), offered[1].includes("add_elements"), offered[2].includes("add_elements")]).toEqual([3, false, false, true]);
  });
});

describe("a Filter Control in Survey Creator's Preview against the handler", () => {
  test("the creator's AI plugin serves it; the header of ai.onRequestSending reaches the host's auth", async () => {
    const seen: Array<string> = [];
    vi.stubGlobal("fetch", fetchTo({ auth: async (req, body) => {
      seen.push(body.contextType + " " + req.headers.get("authorization"));
      return { ok: req.headers.get("authorization") === "Bearer author-1" };
    } }));
    const creator = new SurveyCreatorModel({});
    const ai = new CreatorAIPlugin(creator, { serviceUrl });
    ai.onRequestSending.add((_, o) => { o.headers["Authorization"] = "Bearer author-1"; });
    creator.JSON = { elements: [{ type: "filter", name: "f1", fields }] };
    creator.activeTab = "test";
    const survey: SurveyModel = (creator.getPlugin("test") as any).model.survey;
    const res = await askFilter(survey, "age above 18");
    expect(res).toMatchObject({ status: "answer", conditions: [{ field: "age", operator: "greater", value: 18 }] });
    expect(seen).toEqual(["filter Bearer author-1"]);
    ai.dispose();
  });
});
