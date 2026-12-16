import { afterEach, describe, expect, test, vi } from "vitest";
import { createProvider, start } from "../src/server/start.js";
import { events, stepBody } from "./helpers.js";

// The standalone server from its environment, the real handler and the mock model: what a container runs.
const key = "k".repeat(32), token = "t".repeat(32);
const env = { PORT: "0", SURVEYJS_AI_SIGNING_KEY: key, SURVEYJS_AI_SERVICE_TOKEN: token, SURVEYJS_AI_PROVIDER: "mock" };
const filterBody = (text: string): any => stepBody({ client: { name: "survey-core" }, contextType: "filter", mode: "propose",
  locale: { ui: "en", editing: "en" }, messages: [{ role: "user", text, context: {
    kind: "filter", currentValue: "", guideVersion: "3", locales: { survey: "en" }, truncated: { choices: false, rows: false },
    fields: [{ name: "age", title: "Age", valueType: "number", editor: "text", operators: ["equal", "greater", "less"] }],
  } }] });
const running: Array<{ close(): Promise<void> }> = [];
afterEach(async () => { await Promise.all(running.splice(0).map(s => s.close())); vi.unstubAllGlobals(); });

async function boot(over: { [name: string]: string } = {}) {
  const logs: any[] = [];
  const server = await start({ ...env, ...over }, { log: e => logs.push(e) });
  running.push(server);
  const step = (body: any, headers: { [name: string]: string } = {}) => fetch(`http://127.0.0.1:${server.port}/step`, {
    method: "POST", body: JSON.stringify(body), headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", ...headers } });
  return { server, logs, step };
}

describe("start", () => {
  test("a Filter Control's step through the container: the mock model's filter, signed, and its usage logged by user", async () => {
    const { step, logs } = await boot();
    const res = await step(filterBody("age above 18"), { "X-SurveyJS-AI-User": "u1" });
    const evs = events(await res.text());
    expect(evs.find(e => e.type === "tool_call")?.data.call).toMatchObject({ name: "propose_filter", args: { value: "{age} > 18" } });
    expect(evs.find(e => e.type === "assistant")?.data.message.sig).toMatch(/^q1\.0\./);
    await new Promise(r => setTimeout(r, 50));
    expect(logs.find(e => e.event === "usage")).toEqual({ event: "usage", userId: "u1", requestId: "q1", step: 0, contextType: "filter",
      client: "survey-core", inputTokens: 0, outputTokens: 0 });
    expect(logs.find(e => e.event === "request")).toMatchObject({ path: "/step", status: 200, userId: "u1" });
  });
  test("the start line names the provider, model, prompts and port, and no log holds a secret or the user's text", async () => {
    const { server, logs, step } = await boot({ SURVEYJS_AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-secret" });
    expect(logs[0]).toEqual({ event: "listening", port: server.port, provider: "anthropic", model: "claude-opus-5-5",
      prompts: ["survey-core", "survey-creator-core"] });
    await (await step(filterBody("age above 18"), { Authorization: "Bearer wrong" })).text();
    const all = JSON.stringify(logs);
    [key, token, "sk-ant-secret", "age above 18"].forEach(s => expect(all, s).not.toContain(s));
  });
  test("SURVEYJS_AI_PROMPTS=survey-core serves Filter Controls only", async () => {
    const { step } = await boot({ SURVEYJS_AI_PROMPTS: "survey-core" });
    const res = await step(stepBody({ contextType: "property" }));
    expect([res.status, (await res.json()).code]).toEqual([400, "CONTEXT_TYPE_UNSUPPORTED"]);
    expect((await step(filterBody("age above 18"))).status).toBe(200);
  });
  test("a bad environment fails the start with every problem, and nothing listens", async () => {
    await expect(start({ PORT: "0" }, { log: () => {} })).rejects.toThrow(/SURVEYJS_AI_SIGNING_KEY[\s\S]*SURVEYJS_AI_PROVIDER/);
  });
});

describe("createProvider", () => {
  const prompt = { system: "SYS", messages: [{ role: "user", content: "x" }] as any, tools: [], signal: new AbortController().signal };
  const answer = (body: any) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  test("anthropic gets the model and the key of the environment", async () => {
    const sent: any[] = [];
    vi.stubGlobal("fetch", async (_url: any, init: any) => {
      sent.push({ body: JSON.parse(init.body), headers: new Headers(init.headers) });
      return answer({ id: "m", type: "message", role: "assistant", model: "m", stop_reason: "tool_use", content: [], usage: { input_tokens: 1, output_tokens: 1 } });
    });
    await (await createProvider({ name: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-file" }))(prompt);
    expect([sent[0].body.model, sent[0].headers.get("authorization")]).toEqual(["claude-sonnet-5-5", "Bearer sk-file"]);
  });
  test("openai gets the key, the model and the reasoning effort", async () => {
    const sent: any[] = [];
    vi.stubGlobal("fetch", async (url: any, init: any) => {
      sent.push({ url: String(url), body: JSON.parse(init.body), auth: new Headers(init.headers).get("authorization") });
      return answer({ status: "completed", output: [], usage: { input_tokens: 1, output_tokens: 1 } });
    });
    await (await createProvider({ name: "openai", model: "gpt-x", apiKey: "sk-o", reasoningEffort: "low" }))(prompt);
    expect([sent[0].url, sent[0].body.model, sent[0].body.reasoning, sent[0].auth])
      .toEqual(["https://api.openai.com/v1/responses", "gpt-x", { effort: "low" }, "Bearer sk-o"]);
  });
});
