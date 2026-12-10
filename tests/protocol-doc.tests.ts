import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { bundleDir, pkgRoot } from "./helpers.js";

const doc = (): string => fs.readFileSync(path.join(pkgRoot, "PROTOCOL.md"), "utf8");
const source = (rel: string): string => fs.readFileSync(path.join(pkgRoot, rel), "utf8");

describe("PROTOCOL.md", () => {
  test("every § the code cites is a heading", () => {
    const cited = new Set<string>();
    for (const f of ["src/handler.ts", "scripts/build-bundle.mjs", "tests/bundle.tests.ts", "tests/handler.tests.ts"]) {
      for (const m of source(f).matchAll(/§(\d+(?:\.\d+)?)/g)) cited.add(m[1]);
    }
    expect(cited.size).toBeGreaterThan(6);
    cited.forEach(n => expect(doc(), "§" + n).toMatch(new RegExp("^#{2,3} " + n.replace(".", "\\.") + "[. ]", "m")));
  });
  test("every error code the handler sends, every event and every context type is described", () => {
    const text = doc();
    const codes = new Set([...source("src/handler.ts").matchAll(/code: "([A-Z_]+)"/g)].map(m => m[1]));
    codes.add("TIMEOUT").add("LLM_UNAVAILABLE");
    codes.forEach(c => expect(text, c).toContain("`" + c + "`"));
    ["status", "tool_call", "ask_user", "reply", "assistant", "error", "done"].forEach(e => expect(text, e).toContain("`" + e + "`"));
    const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, "manifest.json"), "utf8"));
    Object.keys(manifest.contexts).forEach(c => expect(text, c).toContain("`" + c + "`"));
  });
});
