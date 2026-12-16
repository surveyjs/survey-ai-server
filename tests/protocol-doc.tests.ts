import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { mergeAIPrompts } from "survey-core/ai";
import { allPrompts, pkgRoot } from "./helpers.js";

const doc = (): string => fs.readFileSync(path.join(pkgRoot, "PROTOCOL.md"), "utf8");
const source = (rel: string): string => fs.readFileSync(path.join(pkgRoot, rel), "utf8");

describe("PROTOCOL.md", () => {
  test("every § the code cites is a heading", () => {
    const cited = new Set<string>();
    for (const f of ["src/handler.ts", "tests/handler.tests.ts", "tests/uniformity.tests.ts"]) {
      for (const m of source(f).matchAll(/§(\d+(?:\.\d+)?)/g)) cited.add(m[1]);
    }
    expect(cited.size).toBeGreaterThan(6);
    cited.forEach(n => expect(doc(), "§" + n).toMatch(new RegExp("^#{2,3} " + n.replace(".", "\\.") + "[. ]", "m")));
  });
  test("every error code the handler sends, every event and every context type is described", () => {
    const text = doc();
    const codes = new Set([...source("src/handler.ts").matchAll(/code: "([A-Z_]+)"/g)].map(m => m[1]));
    // the step core's (prepareAIStep) and the stream's
    codes.add("PROTOCOL_UNSUPPORTED").add("CONTEXT_TYPE_UNSUPPORTED").add("TIMEOUT").add("LLM_UNAVAILABLE");
    codes.forEach(c => expect(text, c).toContain("`" + c + "`"));
    ["status", "tool_call", "ask_user", "reply", "assistant", "error", "done"].forEach(e => expect(text, e).toContain("`" + e + "`"));
    Object.keys(mergeAIPrompts(allPrompts).contexts).forEach(c => expect(text, c).toContain("`" + c + "`"));
  });
});

describe("PROTOCOL.md §9.8 (final review)", () => {
  test("names every code and event the handler logs, and no more", () => {
    const section = doc().split("### 9.8")[1].split("\n## ")[0];
    const logged = new Set<string>(["TIMEOUT", "LLM_UNAVAILABLE"]);
    for (const m of source("src/handler.ts").matchAll(/log\(\{ (?:code|event): "([A-Za-z_]+)"/g)) logged.add(m[1]);
    // logged by the step core of survey-core/ai (runAIStep), through the host's log
    logged.add("DROPPED").add("context_instructions");
    expect(logged.size).toBeGreaterThan(4);
    logged.forEach(c => expect(section, c).toContain("`" + c + "`"));
    expect(section).not.toContain("the error codes of §7");
  });
});

// stage 4.3: the prompts are the libraries', the server has no bundle of its own, and a browser can build the prompt itself
describe("README.md and PROTOCOL.md after the prompts moved to the libraries", () => {
  const readme = (): string => source("README.md");
  test("no removed API is mentioned", () => {
    const removed = ["bundlePath", "BUNDLE_UNAVAILABLE", "settings.ai", "onAIRequestSending", "build:bundle", "defaultBundlePath",
      "serverExternalPackages", "instruction bundle", "dist/bundle", "manifest.json"];
    for (const [name, text] of [["README.md", readme()], ["PROTOCOL.md", doc()]]) {
      removed.forEach(r => expect(text, name + ": " + r).not.toContain(r));
    }
  });
  test("README: the prompts option, the clients' plugins and their headers", () => {
    const text = readme();
    ["prompts: [surveyCorePrompts, creatorPrompts]", "from \"survey-core/ai/prompts\"", "from \"survey-creator-core/ai/prompts\"",
      "new SurveyAIPlugin(survey, { serviceUrl: \"/api/ai\" })", "new CreatorAIPlugin(creator, { serviceUrl: \"/api/ai\" })",
      "SurveyAIPlugin.onRequestSending", "ai.onRequestSending", "§11"].forEach(t => expect(text, t).toContain(t));
  });
  test("PROTOCOL.md: §8 is about the prompts, §11 about local assembly", () => {
    const text = doc();
    expect(text).toMatch(/^## 8\. Versions and the prompts$/m);
    expect(text).toMatch(/^### 8\.5 The prompts$/m);
    const local = text.split("## 11. Local assembly")[1] || "";
    ["onPrompt", "AILocalStepClient", "callback", "not signed", "maxSteps"].forEach(t => expect(local, t).toContain(t));
  });
});

// the integrator model: the model call is the application's, in any language; its code is kept small
describe("the model call for adapter authors (§12), the endpoint of local assembly (§11), the adapters as examples", () => {
  const section = (text: string, n: number): string => {
    const start = text.search(new RegExp("^## " + n + "\\. ", "m"));
    if (start < 0) return "";
    const next = text.slice(start + 1).search(/^## \d+\. /m);
    return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
  };
  test("§12: the contract of provider and onPrompt, and what an adapter translates or may leave to the bridge", () => {
    const s = section(doc(), 12);
    expect(s, "#heading").toMatch(/^## 12\. The model call \(adapters\)$/m);
    ["`{ system, messages, tools }`", "`{ toolCalls, usage? }`", "`provider`", "`onPrompt`", "`toolCallId`", "JSON string", "`bad_json`",
      "strict", "`toolCalls: []`", "`signal`", "`LLM_UNAVAILABLE`", "`id`", "one turn", "OpenAI", "Anthropic"].forEach(t => expect(s, t).toContain(t));
  });
  test("§12: the ready-made adapters of survey-core/ai/adapters; refusals and cut-off answers are failures; a raw endpoint takes only the adapter's fields", () => {
    const s = section(doc(), 12);
    ["survey-core/ai/adapters", "toAnthropicRequest", "fromAnthropicResponse", "toOpenAIChatRequest", "fromOpenAIChatResponse",
      "toOpenAIResponsesRequest", "fromOpenAIResponsesResponse", "`tool_choice: \"required\"`", "Refusals and cut-off answers",
      "only the fields"].forEach(t => expect(s, t).toContain(t));
    expect(s, "#no longer: a refusal is toolCalls: []").not.toContain("a refusal too");
  });
  test("§12: the adapters are beta; a raw endpoint keeps only function tools; the snippet checks the status; Responses wants strict: false; a failure keeps its usage", () => {
    const s = section(doc(), 12);
    ["beta", "only function tools", "r.ok", "The model endpoint answered", "`strict: false`", "`{ error, usage }`", "`onUsage`"]
      .forEach(t => expect(s, t).toContain(t));
  });
  test("README: the ready-made adapters are beta, and a raw endpoint keeps only function tools", () => {
    const r = source("README.md");
    ["beta", "only function tools"].forEach(t => expect(r, t).toContain(t));
  });
  test("README: the example adapters use survey-core/ai/adapters, and a browser can translate too", () => {
    const r = source("README.md");
    ["survey-core/ai/adapters", "toAnthropicRequest", "fromAnthropicResponse", "only the fields"].forEach(t => expect(r, t).toContain(t));
  });
  test("§11: the endpoint onPrompt sends to is a proxy to the model; its guards are the application's", () => {
    const s = section(doc(), 11).toLowerCase().replace(/\s+/g, " ");
    ["proxy", "authorization", "max_tokens", "rate limit", "fixed on the server"].forEach(t => expect(s, t).toContain(t));
  });
  test("README: the contract is the AIProvider type; the adapters are examples; an HTTP provider forwards the neutral prompt", () => {
    const r = source("README.md");
    expect(r).toMatch(/^## Model adapters: examples$/m);
    expect(r).not.toMatch(/^## Providers$/m);
    ["AIProvider", "PROTOCOL.md §12", "MODEL_URL", "Authorization", "JSON.stringify({ system, messages, tools })", "signal,", "test double"]
      .forEach(t => expect(r, t).toContain(t));
  });
  test("each adapter file says it is an example, the mock that it is a test double", () => {
    expect(source("src/providers/anthropic.ts").split("\n")[0], "anthropic").toMatch(/example adapter/i);
    expect(source("src/providers/openai.ts").split("\n")[0], "openai").toMatch(/example adapter/i);
    expect(source("src/providers/mock.ts").split("\n")[0], "mock").toMatch(/test double/i);
  });
});

// the container (README, "Run in a container"): the variables of src/server/config.ts are documented and passed on
describe("README.md and compose.yaml: the standalone server's environment", () => {
  const variables = (): string[] => [...new Set([...source("src/server/config.ts").matchAll(/"((?:SURVEYJS_AI|ANTHROPIC|OPENAI)_[A-Z_]+|PORT)"/g)].map(m => m[1]))];
  test("README names every variable loadConfig reads, the _FILE secrets and how to build and call the image", () => {
    const section = source("README.md").split("## Run in a container")[1]?.split("\n## ")[0] || "";
    expect(variables().length).toBeGreaterThan(8);
    variables().forEach(v => expect(section, v).toContain("`" + v + "`"));
    ["X_FILE", "npm run pack:vendor", "docker compose up", "X-SurveyJS-AI-User", "/healthz", "SURVEY_CORE", "SIGTERM"].forEach(t => expect(section, t).toContain(t));
  });
  test("compose.yaml passes every variable but PORT to the service", () => {
    const compose = source("compose.yaml");
    variables().filter(v => v !== "PORT").forEach(v => expect(compose, v).toMatch(new RegExp("^\\s+" + v + ": ", "m")));
  });
});

// the documented paths of the image work as written (final review)
describe("the container's documented paths", () => {
  const section = (): string => source("README.md").split("## Run in a container")[1]?.split("\n## ")[0] || "";
  const secrets = (): string[] => [...new Set([...source("src/server/config.ts").matchAll(/(?:strong|secret)\("([A-Z_]+)"\)/g)].map(m => m[1]))];
  test("the npm versions of the libraries are written as versions: npm reads survey-core@x.y.z in a spec as a tag", () => {
    for (const [name, text] of [["README.md", section()], ["example.env", source("example.env")], ["Dockerfile", source("Dockerfile")]]) {
      expect(text, name).not.toMatch(/SURVEY_CORE=survey-core@|SURVEY_CREATOR_CORE=survey-creator-core@|\(survey-core@\d/);
    }
    expect(section()).toMatch(/SURVEY_CORE=\d/);
  });
  test("compose.yaml passes X_FILE of every secret, so Docker secrets work with it", () => {
    expect(secrets().length).toBe(4);
    secrets().forEach(v => expect(source("compose.yaml"), v + "_FILE").toMatch(new RegExp("^\\s+" + v + "_FILE: ", "m")));
  });
  test("compose.yaml requires the provider: no silent mock", () => {
    expect(source("compose.yaml")).toMatch(/^\s+SURVEYJS_AI_PROVIDER: \$\{SURVEYJS_AI_PROVIDER:\?/m);
  });
  test("README passes pack:vendor's options after --", () => {
    expect(section()).toContain("npm run pack:vendor -- --core <dir> --creator <dir>");
  });
});
