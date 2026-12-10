// Builds the instruction bundle (PROTOCOL.md §8.5): prompts/ -> dist/bundle. Generates the expression syntax from
// survey-core's parser-tested guide, fills the load_instructions enum of every protocol version, hashes every file and
// writes manifest.json. Usage: node scripts/build-bundle.mjs [outDir]   (default dist/bundle)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lf = (text) => text.replace(/\r\n/g, "\n");
const sha256 = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

function listFiles(dir, base = dir) {
  const res = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) res.push(...listFiles(full, base));
    else res.push(path.relative(base, full).replace(/\\/g, "/"));
  }
  return res;
}

export function renderExpressionSyntax(sections, guideVersion) {
  const lines = [
    "# Expression syntax",
    "",
    `Generated from survey-core expressionGuideSections (guide version ${guideVersion}). Every example marked`,
    "valid parses with the SurveyJS expression parser; every example marked invalid does not.",
    "",
  ];
  for (const section of sections) {
    lines.push(`## ${section.title}`, "", section.text, "");
    for (const ex of section.examples) {
      const note = ex.note ? ` - ${ex.note}` : "";
      lines.push(`- ${ex.isValid ? "valid" : "INVALID"}: \`${ex.expression}\`${note}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

// the sections of the expression guide a filter needs: the ones about survey questions (references, scopes, derived
// keys) do not apply to the fields of a list
export const filterGuideSections = ["Literals", "Comparison", "Logic", "Empty values", "Several values", "Arithmetic", "Functions"];

// the synchronous functions a filter may call: a filter over records waits for none
export function renderFilterFunctions(functions) {
  const lines = ["# Functions you may call", "", "Generated from the functions registered in survey-core. Call only these.", ""];
  functions.filter(f => !f.isAsync).forEach(f => lines.push("- " + (f.signature || f.name + "()") + (f.description ? " - " + f.description : "")));
  return lines.join("\n") + "\n";
}

export async function buildBundle({ srcDir = path.join(pkgRoot, "prompts") } = {}) {
  const surveyCore = await import("survey-core");
  const source = JSON.parse(fs.readFileSync(path.join(srcDir, "manifest.source.json"), "utf8"));
  const files = {};
  for (const rel of listFiles(srcDir)) {
    if (rel === "manifest.source.json") continue;
    files[rel] = lf(fs.readFileSync(path.join(srcDir, rel), "utf8"));
  }
  files["contexts/expression/expression-syntax.md"] = renderExpressionSyntax(surveyCore.expressionGuideSections, surveyCore.expressionGuideVersion);
  files["contexts/filter/expression-syntax.md"] = renderExpressionSyntax(
    surveyCore.expressionGuideSections.filter(s => filterGuideSections.includes(s.title)), surveyCore.expressionGuideVersion);
  files["contexts/filter/functions.md"] = renderFilterFunctions(surveyCore.getExpressionFunctions());
  // load_instructions of each protocol version lists every name a context may load; the server accepts only the
  // names of the request's context
  const names = [];
  Object.values(source.contexts).forEach(ctx => Object.keys(ctx.loadable || {}).forEach(n => { if (!names.includes(n)) names.push(n); }));
  for (const rel of Object.keys(files).filter(f => /^tools\/\d+\.\d+\/load_instructions\.json$/.test(f))) {
    const tool = JSON.parse(files[rel]);
    tool.inputSchema.properties.name.enum = names;
    files[rel] = JSON.stringify(tool, null, 2) + "\n";
  }
  for (const [name, ctx] of Object.entries(source.contexts)) {
    // variants: files the server adds by a field of the context (the property context: one per propertyKind)
    const variants = ctx.variants ? Object.values(ctx.variants.files) : [];
    for (const file of [ctx.root, ...ctx.always, ...Object.values(ctx.loadable || {}), ...variants]) {
      if (files[file] === undefined) throw new Error("bundle: the context " + name + " misses the file " + file);
    }
  }
  const hashes = {};
  Object.keys(files).sort().forEach(rel => { hashes[rel] = sha256(files[rel]); });
  const manifest = {
    protocol: source.protocol,
    guideVersion: surveyCore.expressionGuideVersion,
    contexts: source.contexts,
    limits: source.limits,
    hashes,
  };
  return { manifest, files };
}

export function writeBundle(outDir, { manifest, files }) {
  fs.rmSync(outDir, { recursive: true, force: true });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(outDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(outDir, rel), text, "utf8");
  }
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

async function main() {
  const out = path.resolve(process.argv[2] || path.join(pkgRoot, "dist", "bundle"));
  const built = await buildBundle();
  writeBundle(out, built);
  console.log("bundle:", Object.keys(built.files).length, "files ->", out);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(e); process.exit(1); });
}
