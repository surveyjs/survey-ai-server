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
