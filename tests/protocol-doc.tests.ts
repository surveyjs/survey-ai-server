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
    ["prompts: [surveyCorePrompts, creatorPrompts]", "from \"survey-core/ai-prompts\"", "from \"survey-creator-core/ai-prompts\"",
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
