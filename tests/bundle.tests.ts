import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { ConditionsParser, expressionGuideSections } from "survey-core";
import { bundleDir } from "./helpers.js";

const read = (rel: string): string => fs.readFileSync(path.join(bundleDir, rel), "utf8");
const manifest = (): any => JSON.parse(read("manifest.json"));

describe("the instruction bundle (§8.5)", () => {
  test("the manifest names the protocol versions, not a client or bundle version", () => {
    const m = manifest();
    expect(m.protocol).toEqual(["1.0"]);
    expect([m.bundleVersion, m.creatorRange]).toEqual([undefined, undefined]);
  });
  test("every file of every context is in the bundle, with its hash", () => {
    const m = manifest();
    for (const [name, ctx] of Object.entries<any>(m.contexts)) {
      const variants = ctx.variants ? Object.values(ctx.variants.files) : [];
      for (const file of [ctx.root, ...ctx.always, ...Object.values(ctx.loadable || {}), ...variants] as Array<string>) {
        expect(m.hashes[file], name + ": " + file).toMatch(/^[0-9a-f]{64}$/);
      }
    }
  });
  test("every tool a context offers has a 1.0 schema that lists the context", () => {
    for (const [name, ctx] of Object.entries<any>(manifest().contexts)) {
      for (const tool of ctx.tools) {
        expect(JSON.parse(read("tools/1.0/" + tool + ".json")).contextTypes, name + ": " + tool).toContain(name);
      }
    }
  });
  test("expression-syntax.md is survey-core's guide; every valid example parses", () => {
    const text = read("contexts/expression/expression-syntax.md");
    expressionGuideSections.forEach(s => expect(text, s.title).toContain("## " + s.title + "\n"));
    const valid = [...text.matchAll(/^- valid: `(.+?)`(?: - .*)?$/gm)].map(m => m[1]);
    expect(valid.length).toBeGreaterThan(10);
    valid.forEach(e => expect(new ConditionsParser().parseExpression(e), e).toBeTruthy());
  });
  test("load_instructions lists every name a context may load", () => {
    const names = new Set<string>();
    Object.values<any>(manifest().contexts).forEach(c => Object.keys(c.loadable || {}).forEach(n => names.add(n)));
    const schema = JSON.parse(read("tools/1.0/load_instructions.json"));
    expect([...schema.inputSchema.properties.name.enum].sort()).toEqual([...names].sort());
  });
});
