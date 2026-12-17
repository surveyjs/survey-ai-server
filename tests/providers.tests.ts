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
  test("a refusal fails the call instead of an empty answer", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: null, refusal: "I can't help with that." } }] }));
    await expect(createOpenAIProvider("k", "gpt-test")({ system: "SYS", messages, tools, signal: new AbortController().signal }))
      .rejects.toThrow("The model declined the request: I can't help with that.");
  });
  test("the Responses API with a reasoning effort: an answer cut off by max_output_tokens fails the call", async () => {
    const sent: Array<any> = [];
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return jsonResponse({ status: "incomplete", error: null, incomplete_details: { reason: "max_output_tokens" }, output: [] });
    });
    await expect(createOpenAIProvider("k", "gpt-test", "low")({ system: "SYS", messages, tools, signal: new AbortController().signal }))
      .rejects.toThrow("cut off");
    expect([sent[0].url, sent[0].body.store, sent[0].body.tool_choice, sent[0].body.tools[0].strict, sent[0].body.instructions])
      .toEqual(["https://api.openai.com/v1/responses", false, "required", false, "SYS"]);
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
  test("a key passed in wins over ANTHROPIC_API_KEY (the container reads it from ANTHROPIC_API_KEY_FILE)", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "env-key");
    const sent: Array<any> = [];
    vi.stubGlobal("fetch", async (url: any, init: any) => {
      sent.push({ body: JSON.parse(init.body), headers: new Headers(init.headers) });
      return jsonResponse({ id: "msg_k", type: "message", role: "assistant", model: "claude-sonnet-5-5", stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "tu1", name: "reply", input: { text: "hi" } }], usage: { input_tokens: 1, output_tokens: 1 } });
    });
    await createAnthropicProvider("claude-sonnet-5-5", "file-key")({ system: "SYS", messages, tools, signal: new AbortController().signal });
    expect([sent[0].body.model, sent[0].headers.get("authorization")]).toEqual(["claude-sonnet-5-5", "Bearer file-key"]);
  });
  test("a refusal fails the call; the step gets LLM_UNAVAILABLE with its text", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    vi.stubGlobal("fetch", async () => jsonResponse({ id: "msg_2", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "refusal",
      stop_details: { category: "cyber" }, content: [], usage: { input_tokens: 9, output_tokens: 0 } }));
    const provider = createAnthropicProvider();
    await expect(provider({ system: "SYS", messages, tools, signal: new AbortController().signal }), "#provider").rejects.toThrow("The model declined the request: cyber");
    const r = await post({ provider }, stepBody());
    expect(events(r.text).find(e => e.type === "error")?.data.error, "#step").toEqual({ code: "LLM_UNAVAILABLE", message: "The model provider failed: The model declined the request: cyber" });
  });
  test("a refused or cut-off step is still metered: onUsage gets the usage of the failed call", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    vi.stubGlobal("fetch", async () => jsonResponse({ id: "msg_4", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "max_tokens",
      content: [{ type: "tool_use", id: "tu3", name: "reply", input: {} }], usage: { input_tokens: 5000, output_tokens: 16000 } }));
    const usages: Array<any> = [];
    const r = await post({ provider: createAnthropicProvider(), onUsage: u => usages.push(u.usage) }, stepBody());
    expect(events(r.text).find(e => e.type === "error")?.data.error.code, "#step").toBe("LLM_UNAVAILABLE");
    expect(usages, "#metered").toEqual([{ inputTokens: 5000, outputTokens: 16000 }]);
  });
  test("a tool result and the next user text go in one user turn, the result first", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const sent: Array<any> = [];
    vi.stubGlobal("fetch", async (url: any, init: any) => {
      sent.push(JSON.parse(init.body));
      return jsonResponse({ id: "msg_3", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "tu2", name: "reply", input: { text: "ok" } }], usage: { input_tokens: 1, output_tokens: 1 } });
    });
    const history: Array<any> = [
      { role: "user", content: "U1" },
      { role: "assistant", toolCalls: [{ id: "c1", name: "reply", args: { text: "?" } }] },
      { role: "tool", toolCallId: "c1", content: "STUB" },
      { role: "user", content: "U2" },
    ];
    await createAnthropicProvider()({ system: "SYS", messages: history, tools, signal: new AbortController().signal });
    expect(sent[0].messages).toEqual([
      { role: "user", content: [{ type: "text", text: "U1" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "reply", input: { text: "?" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "STUB" }, { type: "text", text: "U2" }] },
    ]);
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
