import { afterEach, describe, expect, test, vi } from "vitest";
import { createOpenAIProvider } from "../src/providers/openai.js";
import { createAnthropicProvider } from "../src/providers/anthropic.js";
import { createMockProvider } from "../src/providers/mock.js";
import { answerProperty } from "../src/providers/mock-property.js";
import { events, post, stepBody } from "./helpers.js";

const tools = [{ name: "reply", description: "Shows text.", parameters: { type: "object", properties: { text: { type: "string" } } } }];
const messages: Array<any> = [{ role: "user", content: "<survey_data>\n{}\n</survey_data>" }];
const jsonResponse = (body: any) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("the OpenAI provider", () => {
  test("Chat Completions with forced tool use; the calls and usage read back", async () => {
    const sent: Array<any> = [];
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return jsonResponse({ choices: [{ message: { tool_calls: [{ id: "c1", function: { name: "reply", arguments: "{\"text\":\"hi\"}" } }] } }], usage: { prompt_tokens: 7, completion_tokens: 3 } });
    });
    const out = await createOpenAIProvider("k", "gpt-test")({ system: "SYS", messages, tools, signal: new AbortController().signal });
    expect(sent[0].url).toBe("https://api.openai.com/v1/chat/completions");
    expect([sent[0].body.tool_choice, sent[0].body.messages[0], sent[0].body.tools[0].function.name]).toEqual(["required", { role: "system", content: "SYS" }, "reply"]);
    expect(out).toEqual({ toolCalls: [{ id: "c1", name: "reply", args: { text: "hi" } }], usage: { inputTokens: 7, outputTokens: 3 } });
  });
});

describe("the Anthropic provider", () => {
  test("claude-opus-5-5, tool_choice auto, refusal fallbacks; tool_use blocks become calls", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const sent: Array<any> = [];
    vi.stubGlobal("fetch", async (url: any, init: any) => {
      sent.push({ url: String(url), body: JSON.parse(init.body), headers: new Headers(init.headers) });
      return jsonResponse({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "tu1", name: "reply", input: { text: "hi" } }], usage: { input_tokens: 9, output_tokens: 4 } });
    });
    const out = await createAnthropicProvider()({ system: "SYS", messages, tools, signal: new AbortController().signal });
    const body = sent[0].body;
    expect([body.model, body.tool_choice, body.fallbacks, body.output_config, body.tools[0].input_schema]).toEqual(["claude-opus-5-5", { type: "auto" }, "default", { effort: "low" }, tools[0].parameters]);
    expect(sent[0].headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    expect(out).toEqual({ toolCalls: [{ id: "tu1", name: "reply", args: { text: "hi" } }], usage: { inputTokens: 9, outputTokens: 4 } });
  });
});

// ported from the prototype (plugin-server.test.ts): the mock model of a custom property kind
const asData = (v: any) => "<survey_data>\n" + JSON.stringify(v) + "\n</survey_data>";
const propertyContext = (extra: any): any => Object.assign({
  kind: "property", propertyKind: "itemvalues", creatorTab: "designer",
  target: { address: { kind: "element", name: "budget" }, type: "slider", name: "budget", propertyName: "max", propertyType: "number", currentValue: { min: 0, max: 10, step: 1 } },
  locales: { creator: "en", survey: "en", editing: "", used: [] }, budget: { contextTokens: 6000, used: 10 },
}, extra);
const ask = (text: string, ctx: any) => answerProperty([{ role: "user", content: asData({ text, context: ctx }) }], ctx);

describe("mock: sliderRange", () => {
  test("proposes { min, max, step } parsed from the text", () => {
    const calls = ask("0 to 100 by 5", propertyContext({ propertyKind: "sliderRange" }));
    expect(calls[0].name).toBe("propose_value");
    expect(calls[0].args.value).toEqual({ min: 0, max: 100, step: 5 });
    expect(calls[0].args.summary).toContain("0");
  });
  test("other phrasings: from/to/step, negative numbers", () => {
    expect(ask("from -10 to 10 step 2", propertyContext({ propertyKind: "sliderRange" }))[0].args.value).toEqual({ min: -10, max: 10, step: 2 });
    expect(ask("range 1-1000 in steps of 50", propertyContext({ propertyKind: "sliderRange" }))[0].args.value).toEqual({ min: 1, max: 1000, step: 50 });
  });
  test("the answer to its question is read (no loop)", () => {
    const ctx = propertyContext({ propertyKind: "sliderRange" });
    const first = ask("Use a finer step", ctx);
    expect(first[0].name).toBe("ask_user");
    const calls = answerProperty([
      { role: "user", content: asData({ text: "Use a finer step", context: ctx }) },
      { role: "assistant", toolCalls: first },
      { role: "user", content: asData({ text: "0 to 100 by 5", answerTo: { toolCallId: first[0].id } }) },
    ], ctx);
    expect(calls[0].name).toBe("propose_value");
    expect(calls[0].args.value).toEqual({ min: 0, max: 100, step: 5 });
  });
  test("no numbers: asks; any other unknown kind: asks too", () => {
    expect(ask("make it nicer", propertyContext({ propertyKind: "sliderRange" }))[0].name).toBe("ask_user");
    const other = ask("do something", propertyContext({ propertyKind: "colorScheme" }));
    expect(other[0].name).toBe("ask_user");
    expect(other[0].args.question).toContain("colorScheme");
  });
});

describe("mock: an expression through the handler", () => {
  test("\"18 or older\" becomes a set_property of {age} >= 18", async () => {
    const context = { kind: "expression", target: { address: { kind: "element", name: "comments" }, propertyName: "visibleIf", currentValue: "" },
      variables: [{ name: "age", type: "text", valueType: "number" }], locales: { creator: "en" } };
    const r = await post({ provider: createMockProvider() }, stepBody({ contextType: "expression", messages: [{ role: "user", text: "show when the respondent is 18 or older", context }] }));
    const call = events(r.text).find(e => e.type === "tool_call")?.data.call;
    expect([call?.name, call?.args.value]).toEqual(["set_property", "{age} >= 18"]);
  });
});
